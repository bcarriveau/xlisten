#pragma once
// Harness shim for FPP's src/Plugin.h.  Class shapes copied from FPP master
// (FPP_PLUGIN_API_VERSION 6) by default, or from FPP 9.5 with -DSHIM_FPP9,
// so both code paths in FPPPhoneSync.cpp are exercised by the harness.
#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include "log.h"
class MediaDetails;
namespace Json { class Value; }
#ifdef SHIM_FPP9
namespace httpserver { class webserver; }
#else
#define FPP_PLUGIN_API_VERSION 6
#define FPP_PLUGIN_SUPPORTS_UNLOAD() \
    extern "C" int fpp_plugin_supports_unload() { return 1; }
#endif
namespace FPPPlugins {
class Plugin {
public:
    Plugin(const std::string& n) : name(n) {}
    Plugin(const std::string& n, bool) : name(n) {}
    virtual ~Plugin() {}
    const std::string& getName() const { return name; }
    virtual void multiSyncData(const uint8_t* data, int len) {}
#ifndef SHIM_FPP9
    virtual std::function<bool()> shutdown() { return nullptr; }
#endif
protected:
    virtual void settingChanged(const std::string& key, const std::string& value) {}
    std::string name;
    std::map<std::string, std::string> settings;
};
class PlaylistEventPlugin {
public:
    virtual ~PlaylistEventPlugin() {}
    virtual void eventCallback(const char* id, const char* impetus) {}
    virtual void mediaCallback(const Json::Value& playlist, const MediaDetails& mediaDetails) {}
    virtual void playlistCallback(const Json::Value& playlist, const std::string& action, const std::string& section, int item) {}
};
class ChannelOutputPlugin { public: virtual ~ChannelOutputPlugin() {} };
class ChannelDataPlugin { public: virtual ~ChannelDataPlugin() {} };
class APIProviderPlugin {
public:
    virtual ~APIProviderPlugin() {}
#ifdef SHIM_FPP9
    virtual void registerApis(httpserver::webserver* m_ws) {}
    virtual void unregisterApis(httpserver::webserver* m_ws) {}
#else
    virtual void registerApis() {}
    virtual void unregisterApis() {}
#endif
    virtual void addControlCallbacks(std::map<int, std::function<bool(int)>>& callbacks) {}
};
} // namespace FPPPlugins
class FPPPlugin : public FPPPlugins::Plugin, public FPPPlugins::PlaylistEventPlugin, public FPPPlugins::ChannelOutputPlugin, public FPPPlugins::ChannelDataPlugin, public FPPPlugins::APIProviderPlugin {
public:
    FPPPlugin(const std::string& n) : FPPPlugins::Plugin(n) {}
    FPPPlugin(const std::string& n, bool m) : FPPPlugins::Plugin(n, m) {}
    virtual ~FPPPlugin() {}
};
