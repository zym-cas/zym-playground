// Command launcher serves the embedded Zym Playground web build on loopback
// and opens it in the user's default browser. It is packaged as a single
// Windows .exe by scripts/build-windows-exe.mjs.
package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	appID              = "zym-playground"
	launcherToken      = "zym-playground-launcher/v1"
	launcherHeader     = "X-Zym-Launcher"
	defaultBasePort    = 48123
	portScanCount      = 24
	pageCloseGrace     = 20 * time.Second
	neverLoadedGrace   = 2 * time.Minute
	pageIdleExpiry     = 60 * time.Minute
	shutdownTimeout    = 3 * time.Second
	pingIntervalMillis = 5000
)

// The staged webroot is produced by scripts/build-windows-exe.mjs from dist/.
//
//go:embed webroot
var embeddedWebroot embed.FS

// version is set at build time with -X main.version=...
var version = "dev"

func main() {
	log.SetFlags(log.LstdFlags)

	web, err := fs.Sub(embeddedWebroot, "webroot")
	if err != nil {
		fatal("Zym Playground 启动失败", err)
	}
	indexHTML, err := fs.ReadFile(web, "index.html")
	if err != nil {
		fatal("Zym Playground 启动失败", err)
	}

	ln, port, existing, err := listenLocal()
	if err != nil {
		fatal("Zym Playground 无法启动本地服务", err)
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/", port)

	if existing {
		log.Printf("发现已运行的实例，直接打开页面：%s", url)
		if err := openBrowser(url); err != nil {
			fatal("无法打开默认浏览器", err)
		}
		return
	}

	l := &launcher{
		fsys:      web,
		indexHTML: injectLauncherScript(indexHTML),
		tracker:   newTracker(),
		version:   version,
	}

	srv := &http.Server{
		Handler:           l,
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}

	serveErr := make(chan error, 1)
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
		}
	}()

	log.Printf("Zym Playground %s 已就绪：%s", version, url)

	if os.Getenv("ZYM_LAUNCHER_NO_BROWSER") == "" {
		if err := openBrowser(url); err != nil {
			_ = srv.Close()
			fatal("无法打开默认浏览器", err)
		}
	} else {
		log.Printf("已跳过浏览器启动（ZYM_LAUNCHER_NO_BROWSER）")
	}

	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()

	for {
		select {
		case err := <-serveErr:
			fatal("Zym Playground 本地服务异常退出", err)
		case <-ticker.C:
			if stop, reason := l.tracker.shouldStop(); stop {
				log.Printf("页面会话结束（%s），正在退出", reason)
				ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
				_ = srv.Shutdown(ctx)
				cancel()
				return
			}
		}
	}
}

// listenLocal prefers a stable port range so a second launch can discover and
// reuse the first instance instead of starting another server.
func listenLocal() (ln net.Listener, port int, existing bool, err error) {
	if raw := strings.TrimSpace(os.Getenv("ZYM_LAUNCHER_PORT")); raw != "" {
		port, convErr := strconv.Atoi(raw)
		if convErr != nil || port < 1 || port > 65535 {
			return nil, 0, false, fmt.Errorf("ZYM_LAUNCHER_PORT 必须是 1-65535 的整数")
		}
		ln, err = net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			return nil, port, false, err
		}
		return ln, port, false, nil
	}

	for i := 0; i < portScanCount; i++ {
		p := defaultBasePort + i
		ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			return ln, p, false, nil
		}
		if isRunningInstance(p) {
			return nil, p, true, nil
		}
	}

	ln, err = net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, 0, false, err
	}
	return ln, ln.Addr().(*net.TCPAddr).Port, false, nil
}

func isRunningInstance(port int) bool {
	client := &http.Client{Timeout: 400 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/__zym/health", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode == http.StatusOK && resp.Header.Get(launcherHeader) == launcherToken
}

type launcher struct {
	fsys      fs.FS
	indexHTML []byte
	tracker   *tracker
	version   string
}

func (l *launcher) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/__zym/health":
		if !requireMethod(w, r, http.MethodGet) {
			return
		}
		w.Header().Set(launcherHeader, launcherToken)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		pages, pingSeen := l.tracker.stats()
		_ = json.NewEncoder(w).Encode(map[string]any{
			"app":      appID,
			"version":  l.version,
			"ok":       true,
			"pages":    pages,
			"pingSeen": pingSeen,
		})
		return

	case "/__zym/ping":
		if !requireMethod(w, r, http.MethodPost) {
			return
		}
		l.tracker.ping(r.URL.Query().Get("sid"))
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		return

	case "/__zym/bye":
		if !requireMethod(w, r, http.MethodPost) {
			return
		}
		l.tracker.bye(r.URL.Query().Get("sid"))
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		return
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	clean := path.Clean("/" + r.URL.Path)
	if clean == "/" || clean == "/index.html" {
		l.tracker.pageSeen()
		writeIndex(w, r, l.indexHTML)
		return
	}

	name := strings.TrimPrefix(clean, "/")
	if !fs.ValidPath(name) || strings.HasSuffix(clean, "/") {
		http.NotFound(w, r)
		return
	}

	f, err := l.fsys.Open(name)
	if err != nil {
		l.notFoundOrIndex(w, r)
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	seeker, ok := f.(io.ReadSeeker)
	if !ok {
		http.Error(w, "asset is not seekable", http.StatusInternalServerError)
		return
	}

	setAssetHeaders(w, name)
	http.ServeContent(w, r, info.Name(), time.Time{}, seeker)
}

func (l *launcher) notFoundOrIndex(w http.ResponseWriter, r *http.Request) {
	// Client-side routes (no file extension) fall back to the single page.
	if !strings.Contains(path.Base(r.URL.Path), ".") &&
		strings.Contains(r.Header.Get("Accept"), "text/html") {
		l.tracker.pageSeen()
		writeIndex(w, r, l.indexHTML)
		return
	}
	http.NotFound(w, r)
}

func requireMethod(w http.ResponseWriter, r *http.Request, method string) bool {
	if r.Method == method {
		return true
	}
	w.Header().Set("Allow", method)
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	return false
}

func writeIndex(w http.ResponseWriter, r *http.Request, body []byte) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(body))
}

var contentTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".wasm":  "application/wasm",
	".json":  "application/json; charset=utf-8",
	".map":   "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".ico":   "image/x-icon",
	".woff2": "font/woff2",
	".woff":  "font/woff",
	".ttf":   "font/ttf",
	".otf":   "font/otf",
	".txt":   "text/plain; charset=utf-8",
}

func setAssetHeaders(w http.ResponseWriter, name string) {
	if ct, ok := contentTypes[strings.ToLower(path.Ext(name))]; ok {
		w.Header().Set("Content-Type", ct)
	}
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
}

// tracker keeps the process alive while at least one tab is open. Closing the
// last tab triggers a beacon, so the exe exits shortly afterwards.
type tracker struct {
	mu        sync.Mutex
	started   time.Time
	pages     map[string]time.Time
	seenPage  bool
	seenPing  bool
	lastAlive time.Time
}

func newTracker() *tracker {
	now := time.Now()
	return &tracker{
		started:   now,
		pages:     make(map[string]time.Time),
		lastAlive: now,
	}
}

func (t *tracker) pageSeen() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.seenPage = true
	t.lastAlive = time.Now()
}

func (t *tracker) ping(sid string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	t.seenPage = true
	t.seenPing = true
	t.lastAlive = now
	if sid != "" {
		t.pages[sid] = now
	}
}

func (t *tracker) bye(sid string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if sid != "" {
		delete(t.pages, sid)
	}
	t.lastAlive = time.Now()
}

func (t *tracker) stats() (pages int, pingSeen bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.pages), t.seenPing
}

func (t *tracker) shouldStop() (bool, string) {
	t.mu.Lock()
	defer t.mu.Unlock()

	now := time.Now()
	for sid, at := range t.pages {
		if now.Sub(at) > pageIdleExpiry {
			delete(t.pages, sid)
		}
	}

	if !t.seenPage {
		if now.Sub(t.started) > neverLoadedGrace {
			return true, "浏览器没有加载页面"
		}
		return false, ""
	}
	if len(t.pages) > 0 {
		return false, ""
	}

	grace := pageCloseGrace
	if !t.seenPing {
		grace = neverLoadedGrace
	}
	if now.Sub(t.lastAlive) >= grace {
		return true, "页面已关闭"
	}
	return false, ""
}

var launcherSnippet = `<script>
(() => {
  try {
    if (window.__zymLauncherAlive) return;
    window.__zymLauncherAlive = true;
    const sid =
      self.crypto && typeof self.crypto.randomUUID === "function"
        ? self.crypto.randomUUID()
        : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
    const ping = () => {
      try {
        fetch("/__zym/ping?sid=" + encodeURIComponent(sid), {
          method: "POST",
          cache: "no-store",
        })
          .then((response) => response.arrayBuffer())
          .catch(() => {});
      } catch (_) {}
    };
    ping();
    setInterval(ping, ` + strconv.Itoa(pingIntervalMillis) + `);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) ping();
    });
    addEventListener("pageshow", ping);
    addEventListener("pagehide", (event) => {
      if (event.persisted) return;
      const url = "/__zym/bye?sid=" + encodeURIComponent(sid);
      try {
        if (!navigator.sendBeacon || !navigator.sendBeacon(url)) {
          fetch(url, { method: "POST", keepalive: true, cache: "no-store" }).catch(() => {});
        }
      } catch (_) {}
    });
  } catch (_) {}
})();
</script>`

func injectLauncherScript(index []byte) []byte {
	snippet := []byte(launcherSnippet)
	if bytes.Contains(index, []byte("</body>")) {
		return bytes.Replace(index, []byte("</body>"), append(snippet, []byte("</body>")...), 1)
	}
	return append(index, snippet...)
}

func fatal(title string, err error) {
	log.Printf("%s: %v", title, err)
	message := "启动失败。"
	if err != nil {
		message = err.Error()
	}
	showError(title, message+"\n\n请重新双击运行；如果仍然失败，请把这段错误信息反馈给开发者。")
	os.Exit(1)
}
