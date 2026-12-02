#pragma once
// Harness shim for FPP src/MultiSync.h. MultiSyncPlugin is copied verbatim from FPP master.
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>
#include <algorithm>
class MultiSyncPlugin {
public:
    MultiSyncPlugin() {}
    virtual ~MultiSyncPlugin() {}

    virtual void SendSeqOpenPacket(const std::string& filename) {}
    virtual void SendSeqSyncStartPacket(const std::string& filename) {}
    virtual void SendSeqSyncStopPacket(const std::string& filename) {}
    virtual void SendSeqSyncPacket(const std::string& filename, int frames, float seconds) {}
    virtual void ShutdownSync(void) {}

    virtual void SendMediaOpenPacket(const std::string& filename) {}
    virtual void SendMediaSyncStartPacket(const std::string& filename) {}
    virtual void SendMediaSyncStopPacket(const std::string& filename) {}
    virtual void SendMediaSyncPacket(const std::string& filename, float seconds) {}

    virtual void SendBlankingDataPacket(void) {}

    virtual void SendPluginData(const std::string& name, const uint8_t* data, int len) {}
    virtual void SendFPPCommandPacket(const std::string& host, const std::string& cmd, const std::vector<std::string>& args) {}

    virtual void ReceivedSeqOpenPacket(const std::string& filename) {}
    virtual void ReceivedSeqSyncStartPacket(const std::string& filename) {}
    virtual void ReceivedSeqSyncStopPacket(const std::string& filename) {}
    virtual void ReceivedSeqSyncPacket(const std::string& filename, int frames, float seconds) {}

    virtual void ReceivedMediaOpenPacket(const std::string& filename) {}
    virtual void ReceivedMediaSyncStartPacket(const std::string& filename) {}
    virtual void ReceivedMediaSyncStopPacket(const std::string& filename) {}
    virtual void ReceivedMediaSyncPacket(const std::string& filename, float seconds) {}

    virtual void ReceivedBlankingDataPacket(void) {}
    virtual void ReceivedPluginData(const std::string& name, const uint8_t* data, int len) {}
    virtual void ReceivedFPPCommandPacket(const std::string& cmd, const std::vector<std::string>& args) {}
};
class MultiSync {
public:
    static MultiSync INSTANCE;
    bool isMultiSyncEnabled() { return true; }
    void addMultiSyncPlugin(MultiSyncPlugin* p) { std::lock_guard<std::mutex> l(m); plugins.push_back(p); }
    void removeMultiSyncPlugin(MultiSyncPlugin* p) {
        std::lock_guard<std::mutex> l(m);
        plugins.erase(std::remove(plugins.begin(), plugins.end(), p), plugins.end());
    }
    std::vector<MultiSyncPlugin*> getPluginsCopy() { std::lock_guard<std::mutex> l(m); return plugins; }
private:
    std::mutex m;
    std::vector<MultiSyncPlugin*> plugins;
};
