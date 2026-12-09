package cfprobe

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type endpointRoundTrip func(*http.Request) (*http.Response, error)

func (f endpointRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func endpointReply(status int, body string, headers http.Header) *http.Response {
	if headers == nil {
		headers = make(http.Header)
	}
	return &http.Response{StatusCode: status, Header: headers, Body: io.NopCloser(strings.NewReader(body))}
}
func testMigration(t *testing.T) (Config, endpointJob, *ecdsa.PrivateKey) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cfg := defaultConfig()
	cfg.WorkerURL = "https://old.example.test/update"
	cfg.ServerID = "233c6aee-d90b-47fc-99e2-bd3988ff502a"
	cfg.Secret = "synthetic-secret"
	job := endpointJob{ID: "39cba73a-8189-4310-aa4a-5f8da86bd0da", Target: "https://new.example.test/update", PublicKey: hex.EncodeToString(elliptic.Marshal(elliptic.P256(), key.X, key.Y)), Expires: time.Now().Add(time.Hour).UnixMilli()}
	return cfg, job, key
}
func fixtureEndpointSign(t *testing.T, key *ecdsa.PrivateKey, action string, job endpointJob, cfg Config, nonce string) string {
	t.Helper()
	dg := sha256.Sum256(endpointMessage(action, job, cfg, nonce))
	r, s, err := ecdsa.Sign(rand.Reader, key, dg[:])
	if err != nil {
		t.Fatal(err)
	}
	var sig [64]byte
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return hex.EncodeToString(sig[:])
}
func TestEndpointMigrationNeverExposesCredentialsBeforeDestinationProof(t *testing.T) {
	for _, scenario := range []struct {
		typeName, want string
		credentialed   bool
	}{
		{"ok", "", true}, {"tampered-host", "proof_failed", false}, {"wrong-key", "proof_failed", false},
		{"old-proof", "proof_failed", false}, {"redirect-proof", "proof_failed", false},
		{"failed-write", "report_failed", true}, {"redirect-trial", "report_failed", true},
		{"no-wss", "wss_unavailable", false},
	} {
		t.Run(scenario.typeName, func(t *testing.T) {
			cfg, job, key := testMigration(t)
			// Deliberately use a client that would normally follow redirects.
			var proofNonce string
			sent := false
			client := &http.Client{Transport: endpointRoundTrip(func(req *http.Request) (*http.Response, error) {
				if req.URL.Host != "new.example.test" {
					t.Fatal("followed redirect outside authenticated target")
				}
				body, _ := io.ReadAll(req.Body)
				if req.URL.Path == "/update/migration/proof" {
					if len(body) != 0 || req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" {
						t.Fatal("proof unexpectedly received a credential")
					}
					proofNonce = req.Header.Get("X-Fable-Migration-Nonce")
					if len(proofNonce) != 64 {
						t.Fatal("missing cryptographic challenge")
					}
					if scenario.typeName == "redirect-proof" {
						return endpointReply(307, "", http.Header{"Location": []string{"https://elsewhere.example.test/update"}}), nil
					}
					proofJob, proofKey, nonce := job, key, proofNonce
					if scenario.typeName == "tampered-host" {
						proofJob.Target = "https://different.example.test/update"
					}
					if scenario.typeName == "wrong-key" {
						_, _, proofKey = testMigration(t)
					}
					if scenario.typeName == "old-proof" {
						nonce = strings.Repeat("e", 64)
					}
					return endpointReply(200, fmt.Sprintf(`{"signature":"%s"}`, fixtureEndpointSign(t, proofKey, "origin", proofJob, cfg, nonce)), nil), nil
				}
				sent = true
				if req.URL.Path != "/update" || !strings.Contains(string(body), cfg.Secret) || req.Header.Get("X-Fable-Migration-Nonce") != proofNonce {
					t.Fatal("not a signed trial using the original node payload")
				}
				if scenario.typeName == "redirect-trial" {
					return endpointReply(307, "", http.Header{"Location": []string{"https://elsewhere.example.test/update"}}), nil
				}
				if scenario.typeName == "failed-write" {
					return endpointReply(503, "", nil), nil
				}
				return endpointReply(200, "", http.Header{"X-Fable-Migration-Ack": []string{fixtureEndpointSign(t, key, "report", job, cfg, proofNonce)}}), nil
			})}
			reason := tryEndpointJob(context.Background(), client, cfg, job, []byte(`{"secret":"synthetic-secret","metrics":{"cpu":"8.2"}}`),
				func(context.Context, string, Config) bool { return scenario.typeName != "no-wss" })
			if reason != scenario.want || sent != scenario.credentialed {
				t.Fatalf("reason=%q sent=%v", reason, sent)
			}
		})
	}
}
func TestEndpointMigrationCommitKeepsIdentityAndOldQueueAndHonorsLocalRefusal(t *testing.T) {
	cfg, job, _ := testMigration(t)
	path := filepath.Join(t.TempDir(), "agent.conf")
	if err := writeConfig(path, cfg); err != nil {
		t.Fatal(err)
	}
	a := &Agent{cfg: cfg, paths: Paths{ConfigFile: path}, log: newLogger(false)}
	a.reporter = newReportTransport(a)
	a.samples = []metricSample{{at: time.Now(), metrics: map[string]any{"cpu": "4.2"}}}
	change := endpointCommit{current: cfg, job: job}
	local := cfg
	local.DisableEndpointMigration = true
	if err := writeConfig(path, local); err != nil {
		t.Fatal(err)
	}
	if reason := a.commitEndpointMigration(change); reason != "declined" {
		t.Fatalf("local opt out ignored: %q", reason)
	}
	if a.configSnapshot().WorkerURL != cfg.WorkerURL {
		t.Fatal("declined migration changed config")
	}
	if err := writeConfig(path, cfg); err != nil {
		t.Fatal(err)
	}
	if reason := a.commitEndpointMigration(change); reason != "" {
		t.Fatalf("failed to persist migration: %q", reason)
	}
	written, err := readConfig(path)
	if err != nil || written.WorkerURL != job.Target || written.ServerID != cfg.ServerID || written.Secret != cfg.Secret ||
		written.EndpointMigrationTarget != job.Target || written.EndpointMigrationID != job.ID || len(a.samples) != 1 {
		t.Fatal("migration lost identity, proof marker or samples")
	}
	if a.reporter.url() != "wss://new.example.test/update" {
		t.Fatal("live transport did not adopt the proven address")
	}
	next := job
	next.ID = "a3165d83-1a23-4444-ae23-323456789021"
	next.Target = cfg.WorkerURL
	if reason := a.commitEndpointMigration(endpointCommit{current: written, job: next}); reason != "" {
		t.Fatalf("rollback could not commit: %q", reason)
	}
	rolled, err := readConfig(path)
	if err != nil || rolled.WorkerURL != cfg.WorkerURL || rolled.EndpointHistoryScope != cfg.WorkerURL || rolled.ServerID != cfg.ServerID {
		t.Fatal("verified rollback lost the original queue namespace")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if reason := a.commitEndpointMigration(endpointCommit{current: rolled, job: job}); reason != "local_changed" {
		t.Fatalf("config disappearance did not fail safely: %s", reason)
	}
	if a.configSnapshot().WorkerURL != cfg.WorkerURL {
		t.Fatal("failed migration disconnected old endpoint")
	}
}
