package cfprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	agentUpgradeOptInFile         = "panel-upgrade.enabled"
	agentUpgradeMarkerFile        = "panel-upgrade-job.json"
	agentUpgradeOutcomeFile       = "panel-upgrade-result"
	agentUpgradeProtocol          = 1
	agentUpgradePoll              = time.Minute
	agentUpgradeOldWorkerPoll     = 30 * time.Minute
	agentUpgradeMaxExpiry         = time.Hour
	agentUpgradeLaunchTimeout     = 8 * time.Minute
	agentUpgradePhasePrepared     = "prepared"
	agentUpgradePhaseLaunched     = "launched"
	agentUpgradePhaseLaunchFailed = "launch-failed"
	agentUpgradePhaseReported     = "reported"
	agentUpgradeOutcomeFailed     = "failed"
	agentUpgradeOutcomeFinished   = "finished"
)

var agentUpgradeVersionRE = regexp.MustCompile(`^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})[g-z]$`)

// Remote jobs can carry only a target version and identifiers. The installed
// root-owned helper controls where and what to download and verifies the digest.
type agentUpgradeJob struct {
	ID      string `json:"id"`
	Target  string `json:"target_version"`
	Expires int64  `json:"expires_at"`
	State   string `json:"state"`
}

type agentUpgradeMarker struct {
	Job        agentUpgradeJob `json:"job"`
	Scope      string          `json:"scope"`
	LocalProof string          `json:"local_proof"`
	Source     string          `json:"source"`
	Phase      string          `json:"phase"`
	LaunchedAt int64           `json:"launched_at,omitempty"`
}

type agentUpgradeSession struct {
	serviceMonitorSession
	Version string
}

func agentUpgradeSessionFor(cfg Config, version string) agentUpgradeSession {
	if !agentUpgradeVersionRE.MatchString(version) {
		return agentUpgradeSession{}
	}
	session := serviceMonitorSessionFor(cfg)
	if session.Scope.Endpoint == "" {
		return agentUpgradeSession{}
	}
	u, err := url.Parse(session.Scope.Endpoint)
	if err != nil {
		return agentUpgradeSession{}
	}
	u.Path = strings.TrimSuffix(u.Path, "/monitors") + "/agent-upgrade"
	session.Scope.Endpoint = u.String()
	return agentUpgradeSession{serviceMonitorSession: session, Version: version}
}

func agentUpgradeLocalProof(cfg Config) string {
	digest := sha256.Sum256([]byte(cfg.WorkerURL + "\x00" + cfg.ServerID))
	return hex.EncodeToString(digest[:])
}

func newerAgentUpgradeVersion(target, source string) bool {
	if !agentUpgradeVersionRE.MatchString(target) || !agentUpgradeVersionRE.MatchString(source) {
		return false
	}
	a, errA := parseUpdateVersion(target[:len(target)-1])
	b, errB := parseUpdateVersion(source[:len(source)-1])
	if errA != nil || errB != nil {
		return false
	}
	a.fableRevision, b.fableRevision = int(target[len(target)-1]-'a'), int(source[len(source)-1]-'a')
	return compareUpdateVersion(a, b) > 0
}

func (job agentUpgradeJob) valid(now time.Time) bool {
	return serviceMonitorUUID.MatchString(job.ID) && agentUpgradeVersionRE.MatchString(job.Target) &&
		job.Expires > now.UnixMilli() && job.Expires <= now.Add(agentUpgradeMaxExpiry).UnixMilli() &&
		(job.State == "queued" || job.State == "running")
}

func (s agentUpgradeSession) headers() map[string]string {
	return map[string]string{"X-Agent-Version": s.Version, "X-Agent-Upgrade-Enabled": "1"}
}

func fetchAgentUpgrade(ctx context.Context, client serviceMonitorClient, s agentUpgradeSession) (*agentUpgradeJob, error) {
	var payload struct {
		Schema int             `json:"schema"`
		Job    json.RawMessage `json:"job"`
	}
	if err := client.requestWithHeaders(ctx, http.MethodGet, s.serviceMonitorSession, nil, &payload, s.headers()); err != nil {
		return nil, err
	}
	if payload.Schema != agentUpgradeProtocol || len(payload.Job) == 0 {
		return nil, errors.New("invalid Agent upgrade plan")
	}
	if string(payload.Job) == "null" {
		return nil, nil
	}
	var job agentUpgradeJob
	if json.Unmarshal(payload.Job, &job) != nil {
		return nil, errors.New("invalid Agent upgrade job")
	}
	return &job, nil
}

func sendAgentUpgrade(ctx context.Context, client serviceMonitorClient, s agentUpgradeSession, id, state string) bool {
	switch state {
	case "running", "succeeded", "failed", "unsupported":
	default:
		return false
	}
	if ctx.Err() != nil || !serviceMonitorUUID.MatchString(id) {
		return false
	}
	body, err := json.Marshal(struct {
		Schema int    `json:"schema"`
		ID     string `json:"id"`
		State  string `json:"state"`
	}{agentUpgradeProtocol, id, state})
	if err != nil {
		return false
	}
	var receipt struct {
		Schema   int  `json:"schema"`
		Accepted bool `json:"accepted"`
	}
	err = client.requestWithHeaders(ctx, http.MethodPost, s.serviceMonitorSession, body, &receipt, s.headers())
	return err == nil && receipt.Schema == agentUpgradeProtocol && receipt.Accepted
}

// The Linux implementation owns all filesystem and process interactions.
// Keeping them separate lets the state machine be tested without real services.
type agentUpgradeLocal struct {
	allowed func() bool
	load    func() (*agentUpgradeMarker, error)
	save    func(agentUpgradeMarker) error
	outcome func(id string) string
	launch  func(context.Context, agentUpgradeMarker) error
}

func (a *Agent) stepAgentUpgrade(ctx context.Context, now time.Time, client serviceMonitorClient, local agentUpgradeLocal) time.Duration {
	if !local.allowed() {
		return agentUpgradePoll
	}
	cfg := a.configSnapshot()
	session := agentUpgradeSessionFor(cfg, a.version)
	if session.Scope.Endpoint == "" {
		return agentUpgradePoll
	}
	job, err := fetchAgentUpgrade(ctx, client, session)
	if errors.Is(err, errServiceMonitorUnsupported) {
		return agentUpgradeOldWorkerPoll
	}
	if err != nil || job == nil || !job.valid(now) {
		return agentUpgradePoll
	}
	stillAllowed := func() bool {
		return ctx.Err() == nil && local.allowed() && agentUpgradeSessionFor(a.configSnapshot(), a.version) == session
	}
	if !stillAllowed() {
		return agentUpgradePoll
	}
	marker, err := local.load()
	if err != nil {
		// A corrupt or unsafe local journal prevents execution rather than
		// forgetting a prior claim and repeating the upgrade.
		return agentUpgradePoll
	}
	scope := serviceMonitorScopeDigest(session.Scope)
	var recovery bool
	if marker != nil && marker.Scope == scope && marker.Job.ID == job.ID {
		// The Worker may repeat a job but must not mutate its target or TTL.
		if marker.Job.Target != job.Target || marker.Job.Expires != job.Expires || marker.LocalProof != agentUpgradeLocalProof(cfg) {
			return agentUpgradePoll
		}
		switch marker.Phase {
		case agentUpgradePhaseReported:
			return agentUpgradePoll
		case agentUpgradePhaseLaunched, agentUpgradePhaseLaunchFailed:
			if job.State != "running" {
				return agentUpgradePoll
			}
			outcome := local.outcome(job.ID)
			state := ""
			if outcome == agentUpgradeOutcomeFinished && session.Version == job.Target && a.agentUpgradeMetricsACK.Load() {
				// The real target process, following an existing ordinary metrics
				// ACK, is the only process that may say this completed.
				state = "succeeded"
			} else if session.Version == marker.Source && ((marker.Phase == agentUpgradePhaseLaunchFailed || outcome == agentUpgradeOutcomeFailed) ||
				now.UnixMilli()-marker.LaunchedAt >= agentUpgradeLaunchTimeout.Milliseconds()) {
				state = "failed"
			}
			if state != "" && stillAllowed() && sendAgentUpgrade(ctx, client, session, job.ID, state) {
				marker.Phase = agentUpgradePhaseReported
				_ = local.save(*marker)
			}
			return agentUpgradePoll
		case agentUpgradePhasePrepared:
			recovery = true
		default:
			return agentUpgradePoll
		}
	}
	if (!recovery && job.State != "queued") || (recovery && marker.Source != session.Version) {
		return agentUpgradePoll
	}
	if !newerAgentUpgradeVersion(job.Target, session.Version) {
		_ = sendAgentUpgrade(ctx, client, session, job.ID, "unsupported")
		return agentUpgradePoll
	}

	next := agentUpgradeMarker{Job: *job, Scope: scope, LocalProof: agentUpgradeLocalProof(cfg), Source: session.Version, Phase: agentUpgradePhasePrepared}
	if !recovery {
		if marker != nil && marker.Phase == agentUpgradePhaseLaunched && marker.Job.Expires > now.UnixMilli() {
			return agentUpgradePoll
		}
		if err := local.save(next); err != nil {
			return agentUpgradePoll
		}
	}
	if !stillAllowed() || !sendAgentUpgrade(ctx, client, session, job.ID, "running") || !stillAllowed() {
		return agentUpgradePoll
	}

	next.Phase, next.LaunchedAt = agentUpgradePhaseLaunched, now.UnixMilli()
	if err := local.save(next); err != nil {
		return agentUpgradePoll
	}
	if err := local.launch(ctx, next); err != nil {
		next.Phase = agentUpgradePhaseLaunchFailed
		_ = local.save(next)
		if stillAllowed() && sendAgentUpgrade(ctx, client, session, job.ID, "failed") {
			next.Phase = agentUpgradePhaseReported
			_ = local.save(next)
		}
	}
	return agentUpgradePoll
}

func (a *Agent) runAgentUpgradeLane(ctx context.Context, local agentUpgradeLocal, wait time.Duration) {
	client := realServiceMonitorClient()
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-timer.C:
			timer.Reset(a.stepAgentUpgrade(ctx, now, client, local))
		}
	}
}
