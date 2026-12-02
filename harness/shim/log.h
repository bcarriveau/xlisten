#pragma once
// Harness shim for FPP's src/log.h
#include <cstdio>
#define VB_PLUGIN 0
#define VB_SYNC 0
#define _SHIM_LOG(lvl, fmt, ...) fprintf(stderr, "[" lvl "] " fmt, ##__VA_ARGS__)
#define LogErr(f, fmt, ...) _SHIM_LOG("ERR", fmt, ##__VA_ARGS__)
#define LogWarn(f, fmt, ...) _SHIM_LOG("WARN", fmt, ##__VA_ARGS__)
#define LogInfo(f, fmt, ...) _SHIM_LOG("INFO", fmt, ##__VA_ARGS__)
#define LogDebug(f, fmt, ...) do {} while (0)
#define LogExcess(f, fmt, ...) do {} while (0)
