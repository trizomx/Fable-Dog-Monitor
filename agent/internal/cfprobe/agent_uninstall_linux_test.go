//go:build linux

package cfprobe

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestAgentUninstallReceiptsSurviveLostResponse(t *testing.T) {
	var events []string
	var mux sync.Mutex
	appendEvent := func(v string) { mux.Lock(); defer mux.Unlock(); events = append(events, v) }
	var writes atomic.Int32
	key := strings.Repeat("1", 64)
	worker := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/update/agent-uninstall" || r.Header.Get("X-Agent-Uninstall-Key") != key || r.Header.Get("Authorization") != "" {
			t.Error("unsafe receipt request")
		}
		var body struct {
			Schema             int
			ID, State, Failure string
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.Schema != 1 {
			t.Error("bad receipt envelope")
		}
		appendEvent("send:" + body.State)
		if body.State == "succeeded" {
			if writes.Add(1) == 1 {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"schema":1,"accepted":true}`))
	}))
	defer worker.Close()
	keep := true
	gen := int64(1700000000000)
	j := agentUninstallJournal{
		Job: agentUninstallJob{ID: "dbaafbf6-eb2e-4db8-bf70-4b27684845c2", Keep: &keep, Generation: &gen},
		URL: worker.URL + "/update/agent-uninstall", Node: "b3fc9bb3-ea01-46f0-9838-2f521b3bc8b3", Key: key, State: "prepared",
	}
	err := completeAgentUninstall(&j, serviceMonitorClient{http: worker.Client()},
		func(j agentUninstallJournal) error { appendEvent("cleanup"); return nil },
		func(j agentUninstallJournal) error { appendEvent("save:" + j.State); return nil },
		func() error { appendEvent("clear"); return nil }, time.Second, time.Millisecond,
	)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"send:running", "save:cleaning", "cleanup", "save:succeeded", "send:succeeded", "send:succeeded", "clear"}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("events %v; want %v", events, want)
	}
}

func TestAgentUninstallInterruptedDoesNotRerunOrReportSuccess(t *testing.T) {
	got := make(chan string, 1)
	worker := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ State, Failure string }
		_ = json.NewDecoder(r.Body).Decode(&body)
		got <- body.State + ":" + body.Failure
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"schema":1,"accepted":true}`))
	}))
	defer worker.Close()
	keep := false
	gen := int64(1700000000000)
	j := agentUninstallJournal{URL: worker.URL + "/update/agent-uninstall", Node: "b3fc9bb3-ea01-46f0-9838-2f521b3bc8b3",
		Key: strings.Repeat("a", 64), State: "cleaning", Job: agentUninstallJob{ID: "dbaafbf6-eb2e-4db8-bf70-4b27684845c2", Keep: &keep, Generation: &gen}}
	if err := completeAgentUninstall(&j, serviceMonitorClient{http: worker.Client()},
		func(agentUninstallJournal) error { t.Error("ambiguous removal must not rerun"); return nil },
		func(j agentUninstallJournal) error {
			if j.State != "failed" {
				t.Error("expected durable failure")
			}
			return nil
		},
		func() error { return nil }, time.Second, time.Millisecond,
	); err != nil {
		t.Fatal(err)
	}
	if receipt := <-got; receipt != "failed:interrupted" {
		t.Fatalf("unexpected receipt %q", receipt)
	}
}

func TestCancelledAgentUninstallDoesNotTouchInstallation(t *testing.T) {
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusConflict) }))
	defer s.Close()
	keep := true
	gen := int64(1700000000000)
	j := agentUninstallJournal{URL: s.URL + "/update/agent-uninstall", Node: "b3fc9bb3-ea01-46f0-9838-2f521b3bc8b3",
		Key: strings.Repeat("a", 64), State: "prepared", Job: agentUninstallJob{ID: "dbaafbf6-eb2e-4db8-bf70-4b27684845c2", Keep: &keep, Generation: &gen}}
	if err := completeAgentUninstall(&j, serviceMonitorClient{http: s.Client()},
		func(agentUninstallJournal) error { t.Error("must not clean"); return nil },
		func(agentUninstallJournal) error { t.Error("must not advance journal"); return nil },
		func() error { t.Error("must keep journal intact"); return nil }, time.Second, time.Millisecond,
	); err == nil {
		t.Fatal("cancelled claim was accepted")
	}
}

func TestAgentUninstallFailedReceiptSurvivesAckLossAndRequeue(t *testing.T) {
	failCalls := atomic.Int32{}
	allowAck := atomic.Bool{}
	gen := int64(1700000000001)
	keep := false
	jobID := "dbaafbf6-eb2e-4db8-bf70-4b27684845c2"
	oldKey := strings.Repeat("a", 64)
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q struct {
			ID, State, Failure string
			Generation         int64 `json:"generation"`
			Keep               bool  `json:"keep_data"`
		}
		_ = json.NewDecoder(r.Body).Decode(&q)
		if q.ID != jobID || q.Generation != gen || q.Keep || r.Header.Get("X-Agent-Uninstall-Key") != oldKey {
			t.Error("old receipt was not replayed exactly")
		}
		if q.State == "failed" {
			failCalls.Add(1)
			if q.Failure != "local-cleanup" {
				t.Error("wrong failure")
			}
			if !allowAck.Load() {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"schema":1,"accepted":true}`))
	}))
	defer s.Close()
	j := agentUninstallJournal{URL: s.URL + "/update/agent-uninstall", Node: "b3fc9bb3-ea01-46f0-9838-2f521b3bc8b3",
		Key: oldKey, State: "prepared", Job: agentUninstallJob{ID: jobID, Keep: &keep, Generation: &gen}}
	clears, cleanups := 0, 0
	c := serviceMonitorClient{http: s.Client()}
	save := func(agentUninstallJournal) error { return nil }
	cleanup := func(agentUninstallJournal) error { cleanups++; return errors.New("fixture cleanup failed") }
	clear := func() error { clears++; return nil }
	if err := completeAgentUninstall(&j, c, cleanup, save, clear, 90*time.Millisecond, 2*time.Millisecond); err == nil {
		t.Fatal("lost ACK must leave a pending terminal journal")
	}
	if j.State != "failed" || cleanups != 1 || clears != 0 || failCalls.Load() == 0 {
		t.Fatal("failed acknowledgement did not remain pending")
	}
	allowAck.Store(true) // the Worker may now have re-paired/requeued the live node
	if err := completeAgentUninstall(&j, c, cleanup, save, clear, time.Second, time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if cleanups != 1 || clears != 1 {
		t.Fatal("replaying failure repeated destructive work or lost the durable acknowledgment")
	}
}
