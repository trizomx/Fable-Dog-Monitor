package cfprobe

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	ping "github.com/prometheus-community/pro-bing"
)

type serviceMonitorDestination struct {
	host, port string
	url        *url.URL
}

type serviceMonitorProbeDeps struct {
	lookup func(context.Context, string, string) ([]netip.Addr, error)
	dial   func(context.Context, string, string) (net.Conn, error)
	echo   func(context.Context, netip.Addr) (time.Duration, string, *serviceMonitorICMPStats)
}

func realServiceMonitorProbe() serviceMonitorProbeDeps {
	return serviceMonitorProbeDeps{
		lookup: net.DefaultResolver.LookupNetIP,
		dial:   (&net.Dialer{}).DialContext,
		echo:   serviceMonitorICMPEcho,
	}
}

func validServiceMonitorHost(host string) bool {
	if ip, err := netip.ParseAddr(host); err == nil {
		return ip.Zone() == ""
	}
	host = strings.TrimSuffix(host, ".")
	if len(host) > 253 || !strings.Contains(host, ".") {
		return false
	}
	seenAlpha := false
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			switch {
			case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z':
				seenAlpha = true
			case c == '-', c >= '0' && c <= '9':
			default:
				return false
			}
		}
	}
	// Do not hand an alternate spelling of a numeric address to the resolver.
	return seenAlpha
}

func validServiceMonitorPort(port string) bool {
	if len(port) == 0 || len(port) > 5 {
		return false
	}
	for _, c := range port {
		if c < '0' || c > '9' {
			return false
		}
	}
	n, err := strconv.Atoi(port)
	return err == nil && n > 0 && n <= 65535
}

func parseServiceMonitorDestination(kind, target string) (serviceMonitorDestination, bool) {
	var dest serviceMonitorDestination
	if len(target) == 0 || len(target) > 512 || strings.ContainsAny(target, "\x00\r\n\t?#") {
		return dest, false
	}
	switch kind {
	case "http":
		u, err := url.Parse(target)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Opaque != "" || u.Host == "" || strings.HasSuffix(u.Host, ":") || strings.ContainsAny(u.Path, "\x00\r\n\t") {
			return dest, false
		}
		dest.host, dest.port, dest.url = u.Hostname(), u.Port(), u
		// A literal IPv6 host must carry URL brackets; never reinterpret a
		// missing/malformed port as another destination.
		if strings.Contains(dest.host, ":") && !strings.HasPrefix(u.Host, "[") {
			return serviceMonitorDestination{}, false
		}
		if dest.port == "" {
			dest.port = "80"
			if u.Scheme == "https" {
				dest.port = "443"
			}
		}
	case "tcp":
		var err error
		dest.host, dest.port, err = net.SplitHostPort(target)
		if err != nil {
			return serviceMonitorDestination{}, false
		}
	case "icmp":
		dest.host = target
	default:
		return dest, false
	}
	return dest, validServiceMonitorHost(dest.host) && (kind == "icmp" || validServiceMonitorPort(dest.port))
}

var serviceMonitorForbiddenNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("168.63.129.16/32"), // Azure fabric/WireServer
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("224.0.0.0/3"),
	netip.MustParsePrefix("2001::/23"), // special-purpose assignments
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"), // 6to4 can encode disallowed IPv4 networks
	netip.MustParsePrefix("3fff::/20"),
}

var serviceMonitorGlobalIPv6 = netip.MustParsePrefix("2000::/3")

func publicServiceMonitorIP(ip netip.Addr) bool {
	if !ip.IsValid() || ip.Zone() != "" {
		return false
	}
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || (ip.Is6() && !serviceMonitorGlobalIPv6.Contains(ip)) {
		return false
	}
	for _, prefix := range serviceMonitorForbiddenNetworks {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

func (d serviceMonitorProbeDeps) resolve(ctx context.Context, host string) (netip.Addr, string) {
	if ip, err := netip.ParseAddr(host); err == nil {
		if !publicServiceMonitorIP(ip) {
			return netip.Addr{}, "blocked"
		}
		return ip.Unmap(), ""
	}
	// Absolute DNS query: no search-path expansion or re-resolution by dial/HTTP.
	addresses, err := d.lookup(ctx, "ip", strings.TrimSuffix(host, ".")+".")
	if err != nil || len(addresses) == 0 {
		return netip.Addr{}, serviceMonitorErrorCode(err, "dns")
	}
	for _, address := range addresses {
		if !publicServiceMonitorIP(address) {
			return netip.Addr{}, "blocked"
		}
	}
	return addresses[0].Unmap(), ""
}

func serviceMonitorErrorCode(err error, fallback string) string {
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
		return "timeout"
	}
	var verifyErr *tls.CertificateVerificationError
	var unknownCA x509.UnknownAuthorityError
	var mismatch x509.HostnameError
	var invalid x509.CertificateInvalidError
	var badTLSRecord tls.RecordHeaderError
	if errors.As(err, &verifyErr) || errors.As(err, &unknownCA) || errors.As(err, &mismatch) ||
		errors.As(err, &invalid) || errors.As(err, &badTLSRecord) {
		return "tls"
	}
	return fallback
}

type serviceMonitorICMPStats struct {
	PacketsSent int `json:"packets_sent"`
	PacketsLost int `json:"packets_lost"`
}

func serviceMonitorICMPEcho(ctx context.Context, ip netip.Addr) (time.Duration, string, *serviceMonitorICMPStats) {
	deadline, ok := ctx.Deadline()
	remaining := time.Until(deadline)
	if !ok || ctx.Err() != nil || remaining <= 0 {
		return 0, "timeout", nil
	}
	p, err := ping.NewPinger(ip.String()) // a vetted, canonical IP literal only
	if err != nil {
		return 0, "icmp_unavailable", nil
	}
	p.Count = 1
	p.Timeout = remaining
	p.SetPrivileged(true)
	// A library timeout or a task deadline can end an actual probe. Statistics
	// count successful socket writes, not attempted writes or setup failures.
	err = p.RunWithContext(ctx)
	stats := p.Statistics()
	return serviceMonitorICMPOutcome(err, stats.PacketsSent, stats.PacketsRecv, stats.AvgRtt)
}

func serviceMonitorICMPOutcome(err error, sent, received int, rtt time.Duration) (time.Duration, string, *serviceMonitorICMPStats) {
	// Non-deadline errors can represent local setup/send/receive failure; they
	// cannot tell us what the remote endpoint did. Don't infer loss from them.
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return 0, serviceMonitorErrorCode(err, "icmp_unavailable"), nil
	}
	if sent <= 0 || received < 0 || received > sent {
		return 0, serviceMonitorErrorCode(err, "icmp_no_reply"), nil
	}
	counts := &serviceMonitorICMPStats{PacketsSent: sent, PacketsLost: sent - received}
	if received == 0 {
		return 0, "icmp_no_reply", counts
	}
	return rtt, "ok", counts
}

func (d serviceMonitorProbeDeps) run(ctx context.Context, task serviceMonitorTask) (duration time.Duration, code string, icmp *serviceMonitorICMPStats) {
	parent := ctx
	budget := time.Duration(task.TimeoutSeconds) * time.Second
	ctx, cancel := context.WithTimeout(parent, budget)
	defer cancel()
	dest, valid := parseServiceMonitorDestination(nextTraceTargetKind(task.Kind), task.Target)
	if !valid {
		return 0, "invalid_target", nil
	}
	addr, code := d.resolve(ctx, dest.host)
	if code != "" {
		return 0, code, nil
	}
	if isNextTraceKind(task.Kind) {
		cancel() // Installation has a separate bounded budget, not the probe timeout.
		delay, result := runServiceNextTrace(parent, budget, task.Kind, addr, dest.port)
		return delay, result, nil
	}
	if task.Kind == "icmp" {
		return d.echo(ctx, addr)
	}
	pinned := net.JoinHostPort(addr.String(), dest.port)
	started := time.Now()
	if task.Kind == "tcp" {
		conn, err := d.dial(ctx, "tcp", pinned)
		if err != nil {
			return 0, serviceMonitorErrorCode(err, "connect"), nil
		}
		_ = conn.Close()
		return time.Since(started), "ok", nil
	}

	tr := &http.Transport{
		// No environment proxy, redirects, automatic compression or keepalive;
		// one request to exactly the address checked above. The original URL
		// remains the source of the Host header, TLS SNI and certificate identity.
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return d.dial(ctx, network, pinned)
		},
		DisableKeepAlives:      true,
		DisableCompression:     true,
		MaxResponseHeaderBytes: 16 << 10,
	}
	defer tr.CloseIdleConnections()
	client := &http.Client{
		Transport: tr,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dest.url.String(), nil)
	if err != nil {
		return 0, "invalid_target", nil
	}
	res, err := client.Do(req)
	if err != nil {
		return 0, serviceMonitorErrorCode(err, "connect"), nil
	}
	// Do not fetch or retain body content, certificates, redirects or headers.
	_ = res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return 0, "http_status", nil
	}
	return time.Since(started), "ok", nil
}
