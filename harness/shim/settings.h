#pragma once
// Harness shim for FPP's src/settings.h (only what the plugin uses)
#include <string>
std::string shimMediaDir();
std::string shimConfigPath(const std::string& rel);
std::string shimPluginPath(const std::string& rel);
#define FPP_DIR_MEDIA(a) (shimMediaDir() + (a))
#define FPP_DIR_CONFIG(a) shimConfigPath(a)
#define FPP_DIR_PLUGIN(a) shimPluginPath(a)
enum FPPMode { UNKNOWN_MODE = 0, PLAYER_MODE = 2, REMOTE_MODE = 8 };
typedef FPPMode fppMode;
FPPMode getFPPmode(void);
const std::string getFPPmodeStr(FPPMode mode = UNKNOWN_MODE);
