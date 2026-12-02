#pragma once
/*
 * "PSYN" relay packets: the FPP plugin on the show player forwards its
 * in-process MultiSync callbacks (~100/s media on FPP 9.5) to a separate
 * audio server (e.g. the Home Assistant add-on) over UDP.  Plain MultiSync
 * on the wire only carries ~2 media syncs/s, so this keeps player-rate
 * timing when the phones are served from another box.
 *
 *   0  "PSYN"   magic
 *   4  u8       version (1)
 *   5  u8       kind (see Kind)
 *   6  u16 LE   reserved
 *   8  f64 LE   seconds (position)
 *  16  i32 LE   frame (sequence kinds) or -1
 *  20  ...      file name, NUL terminated
 */
#include <arpa/inet.h>
#include <cstdint>
#include <cstring>
#include <netdb.h>
#include <string>
#include <sys/socket.h>
#include <unistd.h>

namespace phonesync {

enum class FwdKind : uint8_t { MediaOpen = 1, MediaStart = 2, MediaStop = 3, MediaSync = 4,
                               SeqOpen = 5, SeqStart = 6, SeqStop = 7, SeqSync = 8 };

struct FwdPacket { FwdKind kind; double seconds; int32_t frame; std::string file; };

inline std::string encodeFwd(FwdKind k, const std::string& file, double seconds, int32_t frame) {
    std::string b(20, '\0');
    memcpy(&b[0], "PSYN", 4);
    b[4] = 1; b[5] = (char)k;
    memcpy(&b[8], &seconds, 8);   // little-endian on every FPP / HA platform
    memcpy(&b[16], &frame, 4);
    b += file.substr(0, 1200);
    b += '\0';
    return b;
}

inline bool decodeFwd(const unsigned char* d, size_t n, FwdPacket& out) {
    if (n < 21 || memcmp(d, "PSYN", 4) != 0 || d[4] != 1) return false;
    out.kind = (FwdKind)d[5];
    memcpy(&out.seconds, d + 8, 8);
    memcpy(&out.frame, d + 16, 4);
    out.file.assign((const char*)d + 20, strnlen((const char*)d + 20, n - 20));
    return true;
}

// Fire-and-forget UDP sender ("host" or "host:port").
class FwdSender {
public:
    bool open(const std::string& spec, int defPort = 32399) {
        close();
        std::string host = spec; int port = defPort;
        size_t c = spec.rfind(':');
        if (c != std::string::npos) { host = spec.substr(0, c); port = atoi(spec.c_str() + c + 1); }
        addrinfo hints{}, *res = nullptr;
        hints.ai_family = AF_INET; hints.ai_socktype = SOCK_DGRAM;
        if (getaddrinfo(host.c_str(), std::to_string(port).c_str(), &hints, &res) != 0 || !res) return false;
        memcpy(&m_addr, res->ai_addr, sizeof(m_addr));
        freeaddrinfo(res);
        m_fd = socket(AF_INET, SOCK_DGRAM, 0);
        return m_fd >= 0;
    }
    void send(FwdKind k, const std::string& f, double s, int32_t fr = -1) {
        if (m_fd < 0) return;
        std::string b = encodeFwd(k, f, s, fr);
        (void)!sendto(m_fd, b.data(), b.size(), MSG_DONTWAIT, (sockaddr*)&m_addr, sizeof(m_addr));
    }
    void close() { if (m_fd >= 0) ::close(m_fd); m_fd = -1; }
    bool ok() const { return m_fd >= 0; }
    ~FwdSender() { close(); }
private:
    int m_fd = -1;
    sockaddr_in m_addr{};
};

} // namespace phonesync
