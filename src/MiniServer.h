#pragma once
/*
 * fpp-phone-sync: MiniServer
 *
 * A small, dependency-free HTTP/1.1 + WebSocket (RFC 6455) server that runs on
 * its own thread with a poll() loop.  Used instead of FPP's web stack so the
 * plugin works the same on FPP 9.x (libhttpserver, no plugin WebSockets) and
 * FPP 10.x/master (drogon): visitors talk only to this port.
 *
 * Serves:
 *   GET /ws              WebSocket upgrade (sync channel)
 *   GET /audio/<path>    files from musicDir, with Range/206 (Safari needs it)
 *   GET /<path>          static files from wwwDir ("/" -> welcome.html; query -> legacy player)
 *   anything the dynamic handler claims (e.g. /status.json)
 *
 * Thread-safety: sendWs()/broadcastWs()/clientCount() may be called from any
 * thread.  Callbacks run on the server thread.
 */
#include <atomic>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace phonesync {

struct HttpRequest {
    std::string method, path, query, version;
    std::map<std::string, std::string> headers; // lower-case keys
    std::string header(const std::string& k) const {
        auto it = headers.find(k);
        return it == headers.end() ? "" : it->second;
    }
};

struct HttpReply {
    int status = 200;
    std::string contentType = "text/plain";
    std::string body;
    std::vector<std::pair<std::string, std::string>> extraHeaders;
};

class MiniServer {
public:
    struct Config {
        int port = 8099;
        std::string bindAddr = "0.0.0.0";
        std::string wwwDir;
        std::string musicDir;
        size_t maxClients = 600;
    };

    using WsOpenFn = std::function<void(int id)>;
    using WsMsgFn = std::function<void(int id, const std::string& msg)>;
    using WsCloseFn = std::function<void(int id)>;
    using HttpFn = std::function<bool(const HttpRequest&, HttpReply&)>; // return true if handled

    explicit MiniServer(Config c);
    ~MiniServer();

    WsOpenFn onWsOpen;
    WsMsgFn onWsMessage;
    WsCloseFn onWsClose;
    HttpFn onHttp;
    std::function<void(const std::string&)> log;

    bool start(std::string* err = nullptr); // binds, then starts the thread
    void stop();                            // stops and joins the thread

    void sendWs(int id, const std::string& text);
    void broadcastWs(const std::string& text);
    size_t clientCount() const { return m_wsCount.load(); }

private:
    struct Conn;
    void loop();
    void acceptAll();
    void onReadable(Conn& c);
    void onWritable(Conn& c);
    void handleHttp(Conn& c, const HttpRequest& r);
    void handleWsData(Conn& c);
    void pumpFile(Conn& c);
    void queueWsFrame(Conn& c, int opcode, const std::string& payload);
    void closeConn(Conn& c);
    void drainOutbox();

    Config m_cfg;
    int m_listen = -1;
    int m_wake[2] = { -1, -1 };
    std::thread m_thread;
    std::atomic<bool> m_run{ false };
    std::atomic<size_t> m_wsCount{ 0 };
    int m_nextId = 1;
    std::map<int, std::unique_ptr<Conn>> m_conns; // server thread only

    std::mutex m_outLock;
    std::vector<std::pair<int, std::shared_ptr<const std::string>>> m_outbox; // id 0 = broadcast
};

std::string wsAcceptKey(const std::string& clientKey);
bool safeRelativePath(const std::string& rel);
bool audioFileAvailable(const std::string& musicDir, const std::string& rel);
std::string urlDecode(const std::string& s);

} // namespace phonesync
