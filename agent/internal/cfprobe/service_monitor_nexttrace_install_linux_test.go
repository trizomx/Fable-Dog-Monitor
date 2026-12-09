//go:build linux

package cfprobe

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

type nextTraceTestResponse func(*http.Request) (*http.Response, error)

func (f nextTraceTestResponse) Do(r *http.Request) (*http.Response, error) { return f(r) }

func TestServiceMonitorNextTraceInstallVerifiesBeforePublishing(t *testing.T) {
	body := []byte("synthetic binary contents")
	release := nextTraceRelease{"nexttrace_linux_amd64", fmt.Sprintf("%x", sha256.Sum256(body)), int64(len(body))}
	fixtures := []struct {
		name       string
		body       []byte
		status     int
		exists, ok bool
	}{
		{"verified binary", body, 200, false, true},
		{"size-matched corruption", bytes.Repeat([]byte("x"), len(body)), 200, false, false},
		{"truncated", body[:len(body)-1], 200, false, false},
		{"oversized", append(bytes.Clone(body), 'x'), 200, false, false},
		{"non-200", body, 503, false, false},
		{"no replacement", body, 200, true, false},
	}
	for _, tc := range fixtures {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			dest := filepath.Join(dir, "nexttrace")
			if tc.exists {
				if err := os.WriteFile(dest, []byte("existing"), 0700); err != nil {
					t.Fatal(err)
				}
			}
			target := nextTraceReleasePrefix + release.file
			client := nextTraceTestResponse(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodGet || r.URL.String() != target || r.Header.Get("Authorization") != "" {
					t.Fatalf("unexpected download request %s %s", r.Method, r.URL)
				}
				return &http.Response{StatusCode: tc.status, ContentLength: -1, Body: io.NopCloser(bytes.NewReader(tc.body))}, nil
			})
			err := downloadServiceNextTrace(context.Background(), client, target, dest, release)
			if (err == nil) != tc.ok {
				t.Fatalf("returned %v", err)
			}
			files, err := os.ReadDir(dir)
			if err != nil {
				t.Fatal(err)
			}
			if !tc.ok && !tc.exists {
				if len(files) != 0 {
					t.Fatal("failed download left files")
				}
				return
			}
			if len(files) != 1 || files[0].Name() != "nexttrace" {
				t.Fatal("unexpected leftover files")
			}
			info, err := files[0].Info()
			if err != nil || info.Mode().Perm() != 0700 {
				t.Fatal("wrong file mode")
			}
			want := body
			if tc.exists {
				want = []byte("existing")
			}
			data, err := os.ReadFile(dest)
			if err != nil || !bytes.Equal(data, want) {
				t.Fatal("wrong executable contents")
			}
		})
	}
}

func TestServiceMonitorNextTraceRedirectPolicy(t *testing.T) {
	client := nextTraceDownloadClient()
	for raw, ok := range map[string]bool{
		"https://release-assets.githubusercontent.com/asset": true,
		"https://objects.githubusercontent.com/asset":        true,
		"http://github.com/asset":                            false,
		"https://github.com.example.org/asset":               false,
		"https://github.com:8888/asset":                      false,
		"https://someone@github.com/asset":                   false,
	} {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		err = client.CheckRedirect(&http.Request{URL: u}, []*http.Request{{}})
		if (err == nil) != ok {
			t.Errorf("%s returned %v", raw, err)
		}
	}
}
