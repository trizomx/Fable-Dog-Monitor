package cfprobe

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const endpointProtocol = "fable-dog-endpoint-v1"
const endpointPoll = 3 * time.Minute

var endpointLabel = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
var endpointNumericHost = regexp.MustCompile(`^[0-9.]+$`)
var endpointUUID = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)

type endpointJob struct {
	ID        string `json:"id"`
	Target    string `json:"target"`
	PublicKey string `json:"public_key"`
	Dry       int    `json:"dry"`
	Expires   int64  `json:"expires"`
}
type endpointSample struct {
	node, endpoint string
	at             time.Time
	body           []byte
}
type endpointCommit struct {
	current Config
	job     endpointJob
	done    chan string
}

func canonicalReportEndpoint(raw string) string {
	if len(raw) > 270 {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.Host != u.Hostname() || u.User != nil ||
		u.RawPath != "" || u.Opaque != "" || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" ||
		(u.Path != "" && u.Path != "/" && u.Path != "/update") {
		return ""
	}
	host := u.Hostname()
	if !strings.Contains(host, ".") || net.ParseIP(host) != nil || endpointNumericHost.MatchString(host) {
		return ""
	}
	for _, suffix := range []string{".localhost", ".local", ".internal", ".home.arpa"} {
		if strings.HasSuffix(host, suffix) {
			return ""
		}
	}
	for _, label := range strings.Split(host, ".") {
		if !endpointLabel.MatchString(label) {
			return ""
		}
	}
	canonical := "https://" + host + "/update"
	if raw != canonical && raw != "https://"+host && raw != "https://"+host+"/" {
		return ""
	}
	return canonical
}
func noEndpointRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
func protectMigratedReport(client *http.Client, cfg Config) *http.Client {
	if cfg.EndpointMigrationID == "" || cfg.EndpointMigrationTarget != cfg.WorkerURL {
		return client
	}
	copy := *client
	copy.CheckRedirect = noEndpointRedirect
	return &copy
}
func endpointMessage(action string, job endpointJob, cfg Config, nonce string) []byte {
	mode := "apply"
	if job.Dry == 1 {
		mode = "test"
	}
	return []byte(strings.Join([]string{endpointProtocol, action, job.ID, cfg.ServerID, canonicalReportEndpoint(cfg.WorkerURL), job.Target, nonce, mode}, "\n"))
}
func verifyEndpointMessage(action string, job endpointJob, cfg Config, nonce, rawSig string) bool {
	pk, err := hex.DecodeString(job.PublicKey)
	if err != nil || len(pk) != 65 {
		return false
	}
	x, y := elliptic.Unmarshal(elliptic.P256(), pk)
	if x == nil {
		return false
	}
	sig, err := hex.DecodeString(rawSig)
	if err != nil || len(sig) != 64 {
		return false
	}
	digest := sha256.Sum256(endpointMessage(action, job, cfg, nonce))
	return ecdsa.Verify(&ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}
func endpointRequest(ctx context.Context, method, endpoint string, cfg Config, authenticated bool, body []byte) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", firstNonEmpty(cfg.UA, defaultUserAgent))
	req.Header.Set("X-Server-ID", cfg.ServerID)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if authenticated {
		req.Header.Set("Authorization", "Bearer "+cfg.Secret)
		req.Header.Set("X-Fable-Migration-Capability", "1")
		allowed := "1"
		if cfg.DisableEndpointMigration {
			allowed = "0"
		}
		req.Header.Set("X-Fable-Migration-Allowed", allowed)
		if cfg.EndpointMigrationTarget == cfg.WorkerURL {
			req.Header.Set("X-Fable-Migration-Applied", cfg.EndpointMigrationID)
		}
	}
	return req, nil
}
func endpointResponse(client *http.Client, req *http.Request, out any) (http.Header, error) {
	safe := *client
	safe.CheckRedirect = noEndpointRedirect
	resp, err := safe.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 204 {
		return nil, errors.New("migration request not accepted")
	}
	max := int64(4096)
	body, err := io.ReadAll(io.LimitReader(resp.Body, max+1))
	if err != nil || int64(len(body)) > max {
		return nil, errors.New("oversized migration response")
	}
	if out != nil {
		if err = json.Unmarshal(body, out); err != nil {
			return nil, err
		}
	}
	return resp.Header, nil
}
func endpointJobState(ctx context.Context, client *http.Client, cfg Config, id, reason string) {
	req, err := endpointRequest(ctx, "POST", canonicalReportEndpoint(cfg.WorkerURL)+"/migration", cfg, true, nil)
	if err != nil {
		return
	}
	req.Header.Set("X-Fable-Migration-Job", id)
	req.Header.Set("X-Fable-Migration-Error", reason)
	_, _ = endpointResponse(client, req, nil)
}

// The caller sends no credential or metrics until a TLS-verified destination
// proves it has the private key supplied to this Agent only via its old TLS site.
func tryEndpointJob(ctx context.Context, client *http.Client, cfg Config, job endpointJob, sample []byte, checkWSS func(context.Context, string, Config) bool) string {
	old := canonicalReportEndpoint(cfg.WorkerURL)
	if canonicalReportEndpoint(job.Target) != job.Target || job.Target == "" || old == "" || old == job.Target ||
		!endpointUUID.MatchString(job.ID) || (job.Dry != 0 && job.Dry != 1) || job.Expires <= time.Now().UnixMilli() {
		return "invalid_target"
	}
	var random [32]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "unavailable"
	}
	nonce := hex.EncodeToString(random[:])
	proof, err := endpointRequest(ctx, "POST", job.Target+"/migration/proof", cfg, false, nil)
	if err != nil {
		return "proof_failed"
	}
	proof.Header.Set("X-Fable-Migration-Job", job.ID)
	proof.Header.Set("X-Fable-Migration-Nonce", nonce)
	var res struct {
		Signature string `json:"signature"`
	}
	if _, err = endpointResponse(client, proof, &res); err != nil || !verifyEndpointMessage("origin", job, cfg, nonce, res.Signature) {
		return "proof_failed"
	}
	if checkWSS != nil && !checkWSS(ctx, job.Target, cfg) {
		return "wss_unavailable"
	}
	trial, err := endpointRequest(ctx, "POST", job.Target, cfg, false, sample)
	if err != nil {
		return "report_failed"
	}
	trial.Header.Set("X-Fable-Migration-Trial", job.ID)
	trial.Header.Set("X-Fable-Migration-Nonce", nonce)
	headers, err := endpointResponse(client, trial, nil)
	if err != nil || !verifyEndpointMessage("report", job, cfg, nonce, headers.Get("X-Fable-Migration-Ack")) {
		return "report_failed"
	}
	return ""
}
func (a *Agent) validateEndpointWSS(ctx context.Context, target string, cfg Config) bool {
	if !a.usesWSSConfig(cfg) {
		return true
	}
	ws, err := reportWebSocketURL(target)
	if err != nil {
		return false
	}
	headers := http.Header{"User-Agent": []string{firstNonEmpty(cfg.UA, defaultUserAgent)}}
	conn, _, _, _, err := dialReportWebSocket(ctx, ws, headers, usePublicDNSResolver(cfg), wssHandshakeTimeout)
	if err != nil {
		// Same backend may intentionally disable realtime using its schedule.
		if handshake, ok := err.(*wsHandshakeError); ok {
			_, inactive := wssScheduleInactiveFromHandshake(handshake)
			return inactive
		}
		return false
	}
	defer conn.Close()
	_, err = a.reporter.waitHello(conn)
	return err == nil
}
func (a *Agent) rememberEndpointSample(cfg Config, body []byte, at time.Time) {
	if cfg.ServerID != "" && a.endpointCommits != nil {
		a.endpointSample.Store(&endpointSample{node: cfg.ServerID, endpoint: cfg.WorkerURL, at: at, body: body})
	}
}
func (a *Agent) runEndpointMigration(ctx context.Context) {
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			resetTimer(timer, a.checkEndpointMigration(ctx))
		}
	}
}

// A local owner can decline without restarting or risking that an ordinary
// dynamic-config write overwrites a concurrently edited config setting.
func (a *Agent) localEndpointMigrationDisabled() bool {
	path := filepath.Join(filepath.Dir(a.paths.ConfigFile), "endpoint-migration.disabled")
	_, err := os.Lstat(path)
	return err == nil || !os.IsNotExist(err)
}
func (a *Agent) checkEndpointMigration(ctx context.Context) time.Duration {
	cfg := a.configSnapshot()
	old := canonicalReportEndpoint(cfg.WorkerURL)
	if old == "" || !endpointUUID.MatchString(cfg.ServerID) || cfg.Secret == "" {
		return endpointPoll
	}
	if disk, err := readConfig(a.paths.ConfigFile); err != nil || disk.WorkerURL != cfg.WorkerURL || disk.ServerID != cfg.ServerID || disk.Secret != cfg.Secret {
		return endpointPoll
	} else if disk.DisableEndpointMigration || a.localEndpointMigrationDisabled() {
		cfg.DisableEndpointMigration = true
	}
	client := newUpdateHTTPClient(10*time.Second, usePublicDNSResolver(cfg))
	client.CheckRedirect = noEndpointRedirect
	defer client.CloseIdleConnections()
	req, err := endpointRequest(ctx, "GET", old+"/migration", cfg, true, nil)
	if err != nil {
		return endpointPoll
	}
	var data struct {
		Job *endpointJob `json:"job"`
	}
	if _, err = endpointResponse(client, req, &data); err != nil || data.Job == nil {
		return endpointPoll
	}
	job := *data.Job
	if cfg.DisableEndpointMigration {
		endpointJobState(ctx, client, cfg, job.ID, "declined")
		return endpointPoll
	}
	sample := a.endpointSample.Load()
	if sample == nil || sample.node != cfg.ServerID || sample.endpoint != cfg.WorkerURL || time.Since(sample.at) > 3*time.Minute {
		return 20 * time.Second
	}
	// Remove stale batches: the target receives a single real observation.
	var body map[string]json.RawMessage
	if json.Unmarshal(sample.body, &body) != nil {
		return endpointPoll
	}
	delete(body, "samples")
	var metrics map[string]json.RawMessage
	if json.Unmarshal(body["metrics"], &metrics) != nil || metrics == nil {
		return endpointPoll
	}
	delete(metrics, "timestamp")
	body["metrics"], _ = json.Marshal(metrics)
	trial, _ := json.Marshal(body)
	if reason := tryEndpointJob(ctx, client, cfg, job, trial, a.validateEndpointWSS); reason != "" {
		endpointJobState(ctx, client, cfg, job.ID, reason)
		return endpointPoll
	}
	if job.Dry == 1 {
		return endpointPoll
	}
	done := make(chan string, 1)
	select {
	case <-ctx.Done():
		return endpointPoll
	case a.endpointCommits <- endpointCommit{current: cfg, job: job, done: done}:
	}
	select {
	case <-ctx.Done():
		return endpointPoll
	case reason := <-done:
		if reason != "" {
			endpointJobState(ctx, client, cfg, job.ID, reason)
			return endpointPoll
		}
		return time.Second // Poll with the durable marker from the new hostname.
	}
}

// Called serially by the main report loop so no reporting cycle can publish
// stale config back to disk. Keep samples, counters and queue namespace intact.
func (a *Agent) commitEndpointMigration(change endpointCommit) string {
	if change.job.Expires <= time.Now().UnixMilli() {
		return "unavailable"
	}
	a.configWriteMu.Lock()
	defer a.configWriteMu.Unlock()
	cfg := a.configSnapshot()
	disk, err := readConfig(a.paths.ConfigFile)
	if err != nil || cfg.ServerID != change.current.ServerID || cfg.Secret != change.current.Secret || cfg.WorkerURL != change.current.WorkerURL ||
		disk.WorkerURL != cfg.WorkerURL || disk.Secret != cfg.Secret || disk.ServerID != cfg.ServerID {
		return "local_changed"
	}
	if cfg.DisableEndpointMigration || disk.DisableEndpointMigration || a.localEndpointMigrationDisabled() {
		return "declined"
	}
	next := cfg
	if cfg.EndpointMigrationTarget != cfg.WorkerURL || cfg.EndpointHistoryScope == "" {
		next.EndpointHistoryScope = cfg.WorkerURL
	}
	next.WorkerURL = change.job.Target
	next.EndpointMigrationTarget = change.job.Target
	next.EndpointMigrationID = change.job.ID
	if writeConfig(a.paths.ConfigFile, next) != nil {
		return "persist_failed"
	}
	if a.reporter != nil {
		a.reporter.switchEndpoint(next.WorkerURL)
	}
	a.setConfig(next)
	a.syncReportTransport()
	a.wakeTick()
	a.log.info("report endpoint migration committed to %s", next.WorkerURL)
	return ""
}
