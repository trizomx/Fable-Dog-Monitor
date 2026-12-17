package cfprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

var agentUninstallKeyRE = regexp.MustCompile(`^[a-f0-9]{64}$`)

type agentUninstallJob struct {
	ID         string `json:"id"`
	Generation *int64 `json:"generation"`
	Keep       *bool  `json:"keep_data"`
	Expires    int64  `json:"expires_at"`
	State      string `json:"state"`
}

type agentUninstallJournal struct {
	Job     agentUninstallJob `json:"job"`
	URL     string            `json:"url"`
	Node    string            `json:"node"`
	Key     string            `json:"key"`
	State   string            `json:"state"`
	Failure string            `json:"failure,omitempty"`
}

func uninstallSession(cfg Config) serviceMonitorSession {
	s := serviceMonitorSessionFor(cfg)
	if s.Scope.Endpoint != "" {
		s.Scope.Endpoint = strings.TrimSuffix(s.Scope.Endpoint, "/monitors") + "/agent-uninstall"
	}
	s.Secret = ""
	return s
}

func (j agentUninstallJournal) session() serviceMonitorSession {
	var s serviceMonitorSession
	u, err := url.Parse(j.URL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" ||
		u.RawQuery != "" || u.ForceQuery || u.RawPath != "" || !strings.HasSuffix(u.Path, "/update/agent-uninstall") ||
		!serviceMonitorUUID.MatchString(j.Node) || !agentUninstallKeyRE.MatchString(j.Key) {
		return s
	}
	s.Scope = serviceMonitorScope{Endpoint: j.URL, Node: j.Node}
	s.UserAgent = defaultUserAgent
	return s
}

func uninstallHeaders(key string) map[string]string {
	return map[string]string{"X-Agent-Uninstall-Key": key, "Authorization": ""}
}

func fetchUninstallJob(ctx context.Context, c serviceMonitorClient, s serviceMonitorSession, key string) (*agentUninstallJob, error) {
	var result struct {
		Schema int                `json:"schema"`
		Job    *agentUninstallJob `json:"job"`
	}
	if err := c.requestWithHeaders(ctx, http.MethodGet, s, nil, &result, uninstallHeaders(key)); err != nil {
		return nil, err
	}
	if result.Schema != 1 {
		return nil, errServiceMonitorUnsupported
	}
	return result.Job, nil
}

func sendUninstallReceipt(ctx context.Context, c serviceMonitorClient, j agentUninstallJournal, state, failure string) bool {
	var result struct {
		Schema   int  `json:"schema"`
		Accepted bool `json:"accepted"`
	}
	body, _ := json.Marshal(struct {
		Schema     int    `json:"schema"`
		ID         string `json:"id"`
		Generation *int64 `json:"generation"`
		KeepData   *bool  `json:"keep_data"`
		State      string `json:"state"`
		Failure    string `json:"failure,omitempty"`
	}{1, j.Job.ID, j.Job.Generation, j.Job.Keep, state, failure})
	return c.requestWithHeaders(ctx, http.MethodPost, j.session(), body, &result, uninstallHeaders(j.Key)) == nil && result.Schema == 1 && result.Accepted
}

func (job agentUninstallJob) valid(now time.Time) bool {
	return serviceMonitorUUID.MatchString(job.ID) && job.Keep != nil && job.Generation != nil && *job.Generation >= 0 &&
		((job.State == "queued" && job.Expires > now.UnixMilli() && job.Expires <= now.Add(time.Hour).UnixMilli()) ||
			job.State == "running")
}
