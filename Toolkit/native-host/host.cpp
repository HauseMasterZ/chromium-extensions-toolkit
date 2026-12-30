#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _CRT_SECURE_NO_WARNINGS
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif

#include <windows.h>
#include <winioctl.h>
#include <objbase.h>
#include <oleauto.h>
#include <setupapi.h>
#include <hidclass.h>
extern "C" {
#include <hidsdi.h>
#include <hidpi.h>
}
#include <physicalmonitorenumerationapi.h>
#include <highlevelmonitorconfigurationapi.h>
#include <lowlevelmonitorconfigurationapi.h>
#include <psapi.h>
#include <pdh.h>
#ifdef GetObject
#undef GetObject
#endif
#include <wbemidl.h>
#include <dxgi.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cwchar>
#include <cwctype>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "dxva2.lib")
#pragma comment(lib, "setupapi.lib")
#pragma comment(lib, "hid.lib")
#pragma comment(lib, "psapi.lib")
#pragma comment(lib, "pdh.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "wbemuuid.lib")
#pragma comment(lib, "kernel32.lib")

namespace {

std::string WideToUtf8(const std::wstring& ws) {
    if (ws.empty()) return std::string();
    int len = WideCharToMultiByte(CP_UTF8, 0, ws.c_str(), (int)ws.size(), nullptr, 0, nullptr, nullptr);
    if (len <= 0) return std::string();
    std::string out((size_t)len, '\0');
    WideCharToMultiByte(CP_UTF8, 0, ws.c_str(), (int)ws.size(), &out[0], len, nullptr, nullptr);
    return out;
}

std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return std::wstring();
    int len = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    if (len <= 0) return std::wstring();
    std::wstring out((size_t)len, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], len);
    return out;
}

struct ScopedWinHandle {
    HANDLE h = INVALID_HANDLE_VALUE;
    ~ScopedWinHandle() { reset(); }
    void reset(HANDLE next = INVALID_HANDLE_VALUE) {
        if (h != INVALID_HANDLE_VALUE && h != nullptr) {
            CloseHandle(h);
        }
        h = next;
    }
    HANDLE release() {
        HANDLE tmp = h;
        h = INVALID_HANDLE_VALUE;
        return tmp;
    }
};

struct ScopedDevInfoSet {
    HDEVINFO h = INVALID_HANDLE_VALUE;
    ~ScopedDevInfoSet() {
        if (h != INVALID_HANDLE_VALUE) {
            SetupDiDestroyDeviceInfoList(h);
        }
    }
};

struct ScopedRegKey {
    HKEY h = nullptr;
    ~ScopedRegKey() {
        if (h) RegCloseKey(h);
    }
};

inline char AsciiLower(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c + ('a' - 'A')) : c;
}

std::string ToLowerAscii(const std::string& s) {
    std::string out = s;
    for (char& c : out) c = AsciiLower(c);
    return out;
}

void TrimAscii(std::string& s) {
    size_t start = 0;
    while (start < s.size() && (s[start] == ' ' || s[start] == '\t' || s[start] == '\0')) start++;
    size_t end = s.size();
    while (end > start && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\0')) end--;
    if (start > 0 || end < s.size()) {
        s = s.substr(start, end - start);
    }
}

bool ContainsCaseInsensitive(const std::string& hay, const std::string& needle) {
    if (needle.empty()) return true;
    if (hay.size() < needle.size()) return false;
    size_t limit = hay.size() - needle.size();
    for (size_t i = 0; i <= limit; i++) {
        size_t j = 0;
        while (j < needle.size() && AsciiLower(hay[i + j]) == AsciiLower(needle[j])) j++;
        if (j == needle.size()) return true;
    }
    return false;
}

bool EqualsCaseInsensitive(const std::string& a, const std::string& b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); i++) {
        if (AsciiLower(a[i]) != AsciiLower(b[i])) return false;
    }
    return true;
}

bool StartsWithCaseInsensitive(const std::string& s, const std::string& prefix) {
    if (s.size() < prefix.size()) return false;
    for (size_t i = 0; i < prefix.size(); i++) {
        if (AsciiLower(s[i]) != AsciiLower(prefix[i])) return false;
    }
    return true;
}

void AppendInt(std::string& sb, int val) {
    char buf[16];
    int n = std::snprintf(buf, sizeof(buf), "%d", val);
    if (n > 0) sb.append(buf, (size_t)n);
}

void AppendFixed1(std::string& sb, double val) {
    char buf[32];
    int n = std::snprintf(buf, sizeof(buf), "%.1f", val);
    if (n > 0) sb.append(buf, (size_t)n);
}

void AppendFixed0(std::string& sb, double val) {
    char buf[32];
    int n = std::snprintf(buf, sizeof(buf), "%.0f", val);
    if (n > 0) sb.append(buf, (size_t)n);
}

std::string FormatFixed1(double val) {
    std::string out;
    AppendFixed1(out, val);
    return out;
}

inline int ClampPercent(int val) {
    return std::max(0, std::min(100, val));
}

inline double BytesToRoundedGB(uint64_t bytes) {
    return std::round(((double)bytes / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0;
}

size_t FindJsonValueStart(const std::string& json, const char* key) {
    if (json.empty() || !key || !key[0]) return std::string::npos;
    size_t keyLen = std::strlen(key);
    size_t pos = 0;
    while (pos < json.size()) {
        size_t q = json.find('"', pos);
        if (q == std::string::npos || q + 1 + keyLen >= json.size()) return std::string::npos;
        if (json.compare(q + 1, keyLen, key) == 0 && json[q + 1 + keyLen] == '"') {
            size_t colon = q + 2 + keyLen;
            while (colon < json.size() && (json[colon] == ' ' || json[colon] == '\t' || json[colon] == '\r' || json[colon] == '\n')) colon++;
            if (colon < json.size() && json[colon] == ':') {
                size_t start = colon + 1;
                while (start < json.size() && (json[start] == ' ' || json[start] == '\t' || json[start] == '\r' || json[start] == '\n')) start++;
                return start < json.size() ? start : std::string::npos;
            }
        }
        pos = q + 1;
    }
    return std::string::npos;
}

void AppendEscapedJson(std::string& sb, const std::string& s, bool isNull = false) {
    if (isNull) {
        sb += "null";
        return;
    }
    sb.push_back('"');
    for (size_t i = 0; i < s.size(); i++) {
        unsigned char c = (unsigned char)s[i];
        switch (c) {
            case '\\': sb += "\\\\"; break;
            case '"':  sb += "\\\""; break;
            case '\n': sb += "\\n"; break;
            case '\r': sb += "\\r"; break;
            case '\t': sb += "\\t"; break;
            case '\b': sb += "\\b"; break;
            case '\f': sb += "\\f"; break;
            default:
                if (c < 32) {
                    char u[8];
                    std::snprintf(u, sizeof(u), "\\u%04x", (unsigned int)c);
                    sb += u;
                } else {
                    sb.push_back((char)c);
                }
                break;
        }
    }
    sb.push_back('"');
}

std::string ExtractJsonString(const std::string& json, const char* key) {
    size_t start = FindJsonValueStart(json, key);
    if (start == std::string::npos || json[start] != '"') return std::string();
    size_t quoteEnd = start + 1;
    while (quoteEnd < json.size()) {
        if (json[quoteEnd] == '"') {
            int bsCount = 0;
            size_t back = quoteEnd - 1;
            while (back >= start && json[back] == '\\') {
                bsCount++;
                if (back == 0) break;
                back--;
            }
            if ((bsCount % 2) == 0) break;
        }
        quoteEnd++;
    }
    if (quoteEnd >= json.size()) return std::string();
    std::string raw = json.substr(start + 1, quoteEnd - start - 1);
    std::string out;
    out.reserve(raw.size());
    for (size_t i = 0; i < raw.size(); i++) {
        if (raw[i] == '\\' && i + 1 < raw.size()) {
            i++;
            char c = raw[i];
            if (c == '"') out.push_back('"');
            else if (c == '\\') out.push_back('\\');
            else if (c == '/') out.push_back('/');
            else if (c == 'b') out.push_back('\b');
            else if (c == 'f') out.push_back('\f');
            else if (c == 'n') out.push_back('\n');
            else if (c == 'r') out.push_back('\r');
            else if (c == 't') out.push_back('\t');
            else if (c == 'u' && i + 4 < raw.size()) {
                unsigned int code = 0;
                if (std::sscanf(raw.substr(i + 1, 4).c_str(), "%x", &code) == 1) {
                    if (code < 0x80) {
                        out.push_back((char)code);
                    } else {
                        wchar_t wc = (wchar_t)code;
                        out += WideToUtf8(std::wstring(1, wc));
                    }
                    i += 4;
                } else {
                    out.push_back('\\');
                    out.push_back(c);
                }
            } else {
                out.push_back(c);
            }
        } else {
            out.push_back(raw[i]);
        }
    }
    return out;
}

int ExtractJsonInt(const std::string& json, const char* key, int defaultVal) {
    size_t start = FindJsonValueStart(json, key);
    if (start == std::string::npos) return defaultVal;
    size_t end = start;
    while (end < json.size() && ((json[end] >= '0' && json[end] <= '9') || json[end] == '-')) end++;
    if (end > start) {
        return std::atoi(json.substr(start, end - start).c_str());
    }
    return defaultVal;
}

bool ExtractJsonBool(const std::string& json, const char* key, bool defaultVal) {
    size_t start = FindJsonValueStart(json, key);
    if (start == std::string::npos) return defaultVal;
    if (start + 4 <= json.size() && EqualsCaseInsensitive(json.substr(start, 4), "true")) return true;
    if (start + 5 <= json.size() && EqualsCaseInsensitive(json.substr(start, 5), "false")) return false;
    return defaultVal;
}

std::mutex StdoutWriteMutex;

bool WriteExactStdout(HANDLE hOut, const void* data, DWORD totalBytes) {
    const uint8_t* ptr = reinterpret_cast<const uint8_t*>(data);
    DWORD writtenTotal = 0;
    while (writtenTotal < totalBytes) {
        DWORD w = 0;
        if (!WriteFile(hOut, ptr + writtenTotal, totalBytes - writtenTotal, &w, nullptr) || w == 0) {
            return false;
        }
        writtenTotal += w;
    }
    return true;
}

bool SendNativeStdoutJson(const std::string& json) {
    HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!hOut || hOut == INVALID_HANDLE_VALUE) return false;
    uint32_t len = (uint32_t)json.size();
    std::lock_guard<std::mutex> lock(StdoutWriteMutex);
    if (!WriteExactStdout(hOut, &len, 4)) return false;
    return len == 0 || WriteExactStdout(hOut, json.data(), len);
}

} // namespace

// ============================================================================
// Shared JSON Profile Loader (hid-profiles.json & monitor-profiles.json)
// ============================================================================
namespace TelemetryConfig {
    constexpr int GAMING_GPU_LOAD_PCT = 20;
    constexpr double GAMING_GPU_WATTS = 35.0;
    constexpr double GAMING_CPU_WATTS = 45.0;
    constexpr int IDLE_GPU_LOAD_PCT = 5;
    constexpr double IDLE_GPU_WATTS = 20.0;
    constexpr double IDLE_CPU_WATTS = 25.0;
    constexpr int GAMING_LOAD_STREAK_MIN = 2;
    constexpr int IDLE_STREAK_MIN = 3;
    constexpr DWORD POLL_INTERVAL_GAMING_MS = 800;
    constexpr DWORD POLL_INTERVAL_IDLE_MS = 1800;
} // namespace TelemetryConfig

namespace ProfileConfig {

struct JsonVal {
    enum class Type { Null, Bool, Number, String, Array, Object };
    Type type = Type::Null;
    bool b = false;
    double n = 0.0;
    std::string s;
    std::vector<JsonVal> arr;
    std::unordered_map<std::string, JsonVal> obj;

    const JsonVal* get(const std::string& key) const {
        if (type != Type::Object) return nullptr;
        auto it = obj.find(key);
        return (it != obj.end()) ? &it->second : nullptr;
    }
    int asInt(int defVal = 0) const {
        return (type == Type::Number) ? (int)std::llround(n) : defVal;
    }
    bool asBool(bool defVal = false) const {
        return (type == Type::Bool) ? b : defVal;
    }
    std::string asString(const std::string& defVal = "") const {
        return (type == Type::String) ? s : defVal;
    }
};

class JsonParser {
    const std::string& src_;
    size_t pos_ = 0;

    void skipWs() {
        while (pos_ < src_.size()) {
            unsigned char c = (unsigned char)src_[pos_];
            if (c == ' ' || c == '\t' || c == '\r' || c == '\n') pos_++;
            else break;
        }
    }

    bool parseString(std::string& out) {
        if (pos_ >= src_.size() || src_[pos_] != '"') return false;
        pos_++;
        out.clear();
        while (pos_ < src_.size()) {
            char c = src_[pos_++];
            if (c == '"') return true;
            if (c == '\\') {
                if (pos_ >= src_.size()) return false;
                char e = src_[pos_++];
                switch (e) {
                    case '"':  out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case '/':  out.push_back('/'); break;
                    case 'b':  out.push_back('\b'); break;
                    case 'f':  out.push_back('\f'); break;
                    case 'n':  out.push_back('\n'); break;
                    case 'r':  out.push_back('\r'); break;
                    case 't':  out.push_back('\t'); break;
                    case 'u': {
                        if (pos_ + 4 > src_.size()) return false;
                        unsigned int cp = 0;
                        if (std::sscanf(src_.c_str() + pos_, "%4x", &cp) != 1) return false;
                        pos_ += 4;
                        if (cp < 0x80u) {
                            out.push_back((char)cp);
                        } else if (cp < 0x800u) {
                            out.push_back((char)(0xC0u | (cp >> 6)));
                            out.push_back((char)(0x80u | (cp & 0x3Fu)));
                        } else {
                            out.push_back((char)(0xE0u | (cp >> 12)));
                            out.push_back((char)(0x80u | ((cp >> 6) & 0x3Fu)));
                            out.push_back((char)(0x80u | (cp & 0x3Fu)));
                        }
                        break;
                    }
                    default: out.push_back(e); break;
                }
            } else {
                out.push_back(c);
            }
        }
        return false;
    }

    bool parseNumber(double& out) {
        size_t start = pos_;
        if (pos_ < src_.size() && src_[pos_] == '-') pos_++;
        size_t digitsStart = pos_;
        while (pos_ < src_.size() && std::isdigit((unsigned char)src_[pos_])) pos_++;
        if (pos_ == digitsStart) return false;
        if (pos_ < src_.size() && src_[pos_] == '.') {
            pos_++;
            while (pos_ < src_.size() && std::isdigit((unsigned char)src_[pos_])) pos_++;
        }
        if (pos_ < src_.size() && (src_[pos_] == 'e' || src_[pos_] == 'E')) {
            pos_++;
            if (pos_ < src_.size() && (src_[pos_] == '+' || src_[pos_] == '-')) pos_++;
            while (pos_ < src_.size() && std::isdigit((unsigned char)src_[pos_])) pos_++;
        }
        std::string numStr = src_.substr(start, pos_ - start);
        char* endPtr = nullptr;
        out = std::strtod(numStr.c_str(), &endPtr);
        return endPtr != numStr.c_str();
    }

    bool parseValue(JsonVal& val, int depth) {
        if (depth > 32) return false;
        skipWs();
        if (pos_ >= src_.size()) return false;
        char c = src_[pos_];
        if (c == 'n' && src_.compare(pos_, 4, "null") == 0) {
            pos_ += 4; val.type = JsonVal::Type::Null; return true;
        }
        if (c == 't' && src_.compare(pos_, 4, "true") == 0) {
            pos_ += 4; val.type = JsonVal::Type::Bool; val.b = true; return true;
        }
        if (c == 'f' && src_.compare(pos_, 5, "false") == 0) {
            pos_ += 5; val.type = JsonVal::Type::Bool; val.b = false; return true;
        }
        if (c == '"') {
            val.type = JsonVal::Type::String;
            return parseString(val.s);
        }
        if (c == '-' || std::isdigit((unsigned char)c)) {
            val.type = JsonVal::Type::Number;
            return parseNumber(val.n);
        }
        if (c == '[') {
            pos_++;
            val.type = JsonVal::Type::Array;
            skipWs();
            if (pos_ < src_.size() && src_[pos_] == ']') { pos_++; return true; }
            while (pos_ < src_.size()) {
                JsonVal item;
                if (!parseValue(item, depth + 1)) return false;
                val.arr.push_back(std::move(item));
                skipWs();
                if (pos_ < src_.size() && src_[pos_] == ',') { pos_++; continue; }
                if (pos_ < src_.size() && src_[pos_] == ']') { pos_++; return true; }
                return false;
            }
            return false;
        }
        if (c == '{') {
            pos_++;
            val.type = JsonVal::Type::Object;
            skipWs();
            if (pos_ < src_.size() && src_[pos_] == '}') { pos_++; return true; }
            while (pos_ < src_.size()) {
                skipWs();
                std::string k;
                if (!parseString(k)) return false;
                skipWs();
                if (pos_ >= src_.size() || src_[pos_] != ':') return false;
                pos_++;
                JsonVal v;
                if (!parseValue(v, depth + 1)) return false;
                val.obj[std::move(k)] = std::move(v);
                skipWs();
                if (pos_ < src_.size() && src_[pos_] == ',') { pos_++; continue; }
                if (pos_ < src_.size() && src_[pos_] == '}') { pos_++; return true; }
                return false;
            }
            return false;
        }
        return false;
    }

public:
    explicit JsonParser(const std::string& src) : src_(src) {}
    bool parse(JsonVal& root) {
        if (src_.size() >= 3 &&
            (unsigned char)src_[0] == 0xEF &&
            (unsigned char)src_[1] == 0xBB &&
            (unsigned char)src_[2] == 0xBF) {
            pos_ = 3;
        }
        if (!parseValue(root, 0)) return false;
        skipWs();
        return pos_ == src_.size();
    }
};

struct HidProfileConfig {
    bool loaded = false;
    uint16_t atkVendorId = 0;
    uint16_t atkUsagePage = 0;
    uint16_t atkUsage = 0;
    uint8_t atkReportId = 0;
    size_t atkPacketSize = 16;
    uint8_t atkChecksumBase = 0;
    uint8_t atkFarDistanceLen = 10;
    int atkGamingConfigIndex = 1;
    std::string atkDefaultFallbackName = "Mouse";
    uint8_t atkCmdBattery = 0;
    uint8_t atkCmdEepromRead = 0;
    uint8_t atkCmdGetConfig = 0;
    uint8_t atkCmdSetConfig = 0;
    uint8_t atkCmdCidMid = 0;
    uint8_t atkCmdFirmware = 0;
    uint8_t atkCmdSetFarDistance = 0;
    uint8_t atkCmdGetFarDistance = 0;
    uint16_t atkEepromRateAddr = 0;
    uint8_t atkEepromRateLen = 0;
    uint16_t atkEepromDebounceAddr = 0;
    uint8_t atkEepromDebounceLen = 0;
    uint16_t atkEepromDpiClassicAddr = 0;
    uint16_t atkEepromDpi3955Addr = 0;
    DWORD atkQueryTimeoutMs = 150;
    DWORD atkFarDistanceReadTimeoutMs = 150;
    DWORD atkFarDistanceWriteTimeoutMs = 400;
    DWORD atkSwitchConfigTimeoutMs = 400;
    DWORD atkSwitchConfigReadbackTimeoutMs = 250;
    DWORD atkSwitchRateReadbackTimeoutMs = 200;
    DWORD atkSwitchSettleDelayMs = 20;
    std::unordered_map<std::string, std::string> atkSensorMap;
    std::unordered_map<int, std::string> atkRateMap;

    uint16_t mchoseVendorId = 0;
    uint16_t mchoseUsagePage = 0;
    uint16_t mchoseUsage = 0;
};

struct MonitorVendorQuirk {
    uint8_t mprtVcp = 0xEF;
    std::string eaRole = "freeSync";
    bool freeSyncReadOnly = false;
    uint8_t freeSyncVcp = 0;
};

struct MonitorProfileConfig {
    bool loaded = false;
    uint8_t vcpBrightness = 0x10;
    uint8_t vcpContrast = 0x12;
    uint8_t vcpColorPreset = 0x14;
    uint8_t vcpGainR = 0x16;
    uint8_t vcpGainG = 0x18;
    uint8_t vcpGainB = 0x1A;
    uint8_t vcpInputSource = 0x60;
    uint8_t vcpMprtE5 = 0xE5;
    uint8_t vcpOverdrive = 0xE8;
    uint8_t vcpVendorEa = 0xEA;
    uint8_t vcpFreeSyncEd = 0xED;
    uint8_t vcpMprtEf = 0xEF;
    MonitorVendorQuirk defaultQuirk;
    std::unordered_map<std::string, MonitorVendorQuirk> vendorQuirks;

    MonitorVendorQuirk getQuirkForPnp(const std::string& pnpId) const {
        if (!pnpId.empty()) {
            for (const auto& kvp : vendorQuirks) {
                if (StartsWithCaseInsensitive(pnpId, kvp.first.c_str())) {
                    return kvp.second;
                }
            }
        }
        return defaultQuirk;
    }
};

HidProfileConfig Hid;
MonitorProfileConfig Monitor;

std::string ReadUtf8FileWin32(const std::wstring& path) {
    HANDLE hFile = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (hFile == INVALID_HANDLE_VALUE) return std::string();
    std::string out;
    LARGE_INTEGER sz{};
    if (GetFileSizeEx(hFile, &sz) && sz.QuadPart > 0 && sz.QuadPart < 1024 * 1024) {
        out.resize((size_t)sz.QuadPart);
        DWORD total = 0;
        while (total < (DWORD)sz.QuadPart) {
            DWORD chunk = 0;
            if (!ReadFile(hFile, &out[total], (DWORD)sz.QuadPart - total, &chunk, nullptr) || chunk == 0) {
                out.clear();
                break;
            }
            total += chunk;
        }
    }
    CloseHandle(hFile);
    return out;
}

std::wstring GetToolkitParentDir() {
    wchar_t exePath[MAX_PATH]{};
    DWORD n = GetModuleFileNameW(nullptr, exePath, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) return L"";
    std::wstring dir(exePath, n);
    size_t slash = dir.find_last_of(L"\\/");
    if (slash == std::wstring::npos) return L"";
    dir.resize(slash);
    slash = dir.find_last_of(L"\\/");
    if (slash == std::wstring::npos) return L"";
    dir.resize(slash);
    return dir;
}

void ParseVendorQuirk(const JsonVal& obj, MonitorVendorQuirk& out) {
    if (const auto* v = obj.get("mprtVcp")) out.mprtVcp = (uint8_t)v->asInt(out.mprtVcp);
    if (const auto* v = obj.get("eaRole")) out.eaRole = v->asString(out.eaRole);
    if (const auto* v = obj.get("freeSyncReadOnly")) out.freeSyncReadOnly = v->asBool(out.freeSyncReadOnly);
    if (const auto* v = obj.get("freeSyncVcp")) out.freeSyncVcp = (uint8_t)v->asInt(out.freeSyncVcp);
}

void LoadProfilesFromDisk() {
    std::wstring parentDir = GetToolkitParentDir();
    if (parentDir.empty()) return;

    // 1. hid-profiles.json
    std::string hidText = ReadUtf8FileWin32(parentDir + L"\\hid-profiles.json");
    JsonVal hidRoot;
    if (!hidText.empty() && JsonParser(hidText).parse(hidRoot)) {
        if (const auto* atk = hidRoot.get("atk")) {
            Hid.atkVendorId = (uint16_t)(atk->get("vendorId") ? atk->get("vendorId")->asInt() : 0);
            Hid.atkUsagePage = (uint16_t)(atk->get("usagePage") ? atk->get("usagePage")->asInt() : 0);
            Hid.atkUsage = (uint16_t)(atk->get("usage") ? atk->get("usage")->asInt() : 0);
            Hid.atkReportId = (uint8_t)(atk->get("reportId") ? atk->get("reportId")->asInt() : 0);
            int pktSz = atk->get("packetSize") ? atk->get("packetSize")->asInt(16) : 16;
            Hid.atkPacketSize = (pktSz > 0 && pktSz <= 64) ? (size_t)pktSz : 16;
            Hid.atkChecksumBase = (uint8_t)(atk->get("checksumBase") ? atk->get("checksumBase")->asInt() : 0);
            Hid.atkFarDistanceLen = (uint8_t)(atk->get("farDistanceLen") ? atk->get("farDistanceLen")->asInt(10) : 10);
            Hid.atkGamingConfigIndex = atk->get("gamingConfigIndex") ? atk->get("gamingConfigIndex")->asInt(1) : 1;
            Hid.atkDefaultFallbackName = atk->get("defaultFallbackName") ? atk->get("defaultFallbackName")->asString("Mouse") : "Mouse";
            if (const auto* cmds = atk->get("commands")) {
                if (const auto* v = cmds->get("battery")) Hid.atkCmdBattery = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("eepromRead")) Hid.atkCmdEepromRead = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("getConfig")) Hid.atkCmdGetConfig = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("setConfig")) Hid.atkCmdSetConfig = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("cidMid")) Hid.atkCmdCidMid = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("firmware")) Hid.atkCmdFirmware = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("setFarDistance")) Hid.atkCmdSetFarDistance = (uint8_t)v->asInt();
                if (const auto* v = cmds->get("getFarDistance")) Hid.atkCmdGetFarDistance = (uint8_t)v->asInt();
            }
            if (const auto* ee = atk->get("eeprom")) {
                if (const auto* v = ee->get("rateAddr")) Hid.atkEepromRateAddr = (uint16_t)v->asInt();
                if (const auto* v = ee->get("rateLen")) Hid.atkEepromRateLen = (uint8_t)v->asInt();
                if (const auto* v = ee->get("debounceAddr")) Hid.atkEepromDebounceAddr = (uint16_t)v->asInt();
                if (const auto* v = ee->get("debounceLen")) Hid.atkEepromDebounceLen = (uint8_t)v->asInt();
                if (const auto* v = ee->get("dpiClassicAddr")) Hid.atkEepromDpiClassicAddr = (uint16_t)v->asInt();
                if (const auto* v = ee->get("dpi3955Addr")) Hid.atkEepromDpi3955Addr = (uint16_t)v->asInt();
            }
            if (const auto* to = atk->get("timeouts")) {
                if (const auto* v = to->get("queryMs")) Hid.atkQueryTimeoutMs = (DWORD)v->asInt(150);
                if (const auto* v = to->get("farDistanceReadMs")) Hid.atkFarDistanceReadTimeoutMs = (DWORD)v->asInt(150);
                if (const auto* v = to->get("farDistanceWriteMs")) Hid.atkFarDistanceWriteTimeoutMs = (DWORD)v->asInt(400);
                if (const auto* v = to->get("switchConfigMs")) Hid.atkSwitchConfigTimeoutMs = (DWORD)v->asInt(400);
                if (const auto* v = to->get("switchConfigReadbackMs")) Hid.atkSwitchConfigReadbackTimeoutMs = (DWORD)v->asInt(250);
                if (const auto* v = to->get("switchRateReadbackMs")) Hid.atkSwitchRateReadbackTimeoutMs = (DWORD)v->asInt(200);
                if (const auto* v = to->get("switchSettleDelayMs")) Hid.atkSwitchSettleDelayMs = (DWORD)v->asInt(20);
            }
            if (const auto* sm = atk->get("sensorMap"); sm && sm->type == JsonVal::Type::Object) {
                for (const auto& kvp : sm->obj) {
                    if (kvp.second.type == JsonVal::Type::String) {
                        Hid.atkSensorMap[kvp.first] = kvp.second.s;
                    }
                }
            }
            if (const auto* rm = atk->get("rateMap"); rm && rm->type == JsonVal::Type::Object) {
                for (const auto& kvp : rm->obj) {
                    if (kvp.second.type == JsonVal::Type::String) {
                        Hid.atkRateMap[std::atoi(kvp.first.c_str())] = kvp.second.s;
                    }
                }
            }
        }
        if (const auto* kb = hidRoot.get("mchose")) {
            Hid.mchoseVendorId = (uint16_t)(kb->get("vendorId") ? kb->get("vendorId")->asInt() : 0);
            Hid.mchoseUsagePage = (uint16_t)(kb->get("usagePage") ? kb->get("usagePage")->asInt() : 0);
            Hid.mchoseUsage = (uint16_t)(kb->get("usage") ? kb->get("usage")->asInt() : 0);
        }
        Hid.loaded = true;
    }

    // 2. monitor-profiles.json
    std::string monText = ReadUtf8FileWin32(parentDir + L"\\monitor-profiles.json");
    JsonVal monRoot;
    if (!monText.empty() && JsonParser(monText).parse(monRoot)) {
        if (const auto* vcp = monRoot.get("vcpCodes")) {
            if (const auto* v = vcp->get("brightness")) Monitor.vcpBrightness = (uint8_t)v->asInt(Monitor.vcpBrightness);
            if (const auto* v = vcp->get("contrast")) Monitor.vcpContrast = (uint8_t)v->asInt(Monitor.vcpContrast);
            if (const auto* v = vcp->get("colorPreset")) Monitor.vcpColorPreset = (uint8_t)v->asInt(Monitor.vcpColorPreset);
            if (const auto* v = vcp->get("gainR")) Monitor.vcpGainR = (uint8_t)v->asInt(Monitor.vcpGainR);
            if (const auto* v = vcp->get("gainG")) Monitor.vcpGainG = (uint8_t)v->asInt(Monitor.vcpGainG);
            if (const auto* v = vcp->get("gainB")) Monitor.vcpGainB = (uint8_t)v->asInt(Monitor.vcpGainB);
            if (const auto* v = vcp->get("inputSource")) Monitor.vcpInputSource = (uint8_t)v->asInt(Monitor.vcpInputSource);
            if (const auto* v = vcp->get("mprtE5")) Monitor.vcpMprtE5 = (uint8_t)v->asInt(Monitor.vcpMprtE5);
            if (const auto* v = vcp->get("overdrive")) Monitor.vcpOverdrive = (uint8_t)v->asInt(Monitor.vcpOverdrive);
            if (const auto* v = vcp->get("vendorEa")) Monitor.vcpVendorEa = (uint8_t)v->asInt(Monitor.vcpVendorEa);
            if (const auto* v = vcp->get("freeSyncEd")) Monitor.vcpFreeSyncEd = (uint8_t)v->asInt(Monitor.vcpFreeSyncEd);
            if (const auto* v = vcp->get("mprtEf")) Monitor.vcpMprtEf = (uint8_t)v->asInt(Monitor.vcpMprtEf);
        }
        if (const auto* dq = monRoot.get("defaultQuirk")) {
            ParseVendorQuirk(*dq, Monitor.defaultQuirk);
        }
        if (const auto* vq = monRoot.get("vendorQuirks"); vq && vq->type == JsonVal::Type::Object) {
            for (const auto& kvp : vq->obj) {
                MonitorVendorQuirk q = Monitor.defaultQuirk;
                ParseVendorQuirk(kvp.second, q);
                Monitor.vendorQuirks[kvp.first] = std::move(q);
            }
        }
        Monitor.loaded = true;
    }
}

} // namespace ProfileConfig

// ============================================================================
// Native Win32 HID Peripheral Host (Loaded from Toolkit/hid-profiles.json)
// ============================================================================
namespace HidHost {

#define ATK_VENDOR_ID (ProfileConfig::Hid.atkVendorId)
#define ATK_USAGE_PAGE (ProfileConfig::Hid.atkUsagePage)
#define ATK_USAGE (ProfileConfig::Hid.atkUsage)
#define ATK_REPORT_ID (ProfileConfig::Hid.atkReportId)
#define ATK_PACKET_SIZE (ProfileConfig::Hid.atkPacketSize)
#define ATK_CHECKSUM_BASE (ProfileConfig::Hid.atkChecksumBase)
#define ATK_CMD_BATTERY (ProfileConfig::Hid.atkCmdBattery)
#define ATK_CMD_EEPROM_READ (ProfileConfig::Hid.atkCmdEepromRead)
#define ATK_CMD_GET_CONFIG (ProfileConfig::Hid.atkCmdGetConfig)
#define ATK_CMD_SET_CONFIG (ProfileConfig::Hid.atkCmdSetConfig)
#define ATK_CMD_CID_MID (ProfileConfig::Hid.atkCmdCidMid)
#define ATK_CMD_FIRMWARE (ProfileConfig::Hid.atkCmdFirmware)
#define ATK_CMD_SET_FAR_DISTANCE (ProfileConfig::Hid.atkCmdSetFarDistance)
#define ATK_CMD_GET_FAR_DISTANCE (ProfileConfig::Hid.atkCmdGetFarDistance)
#define ATK_FAR_DISTANCE_LEN (ProfileConfig::Hid.atkFarDistanceLen)
#define ATK_GAMING_CONFIG_INDEX (ProfileConfig::Hid.atkGamingConfigIndex)
#define ATK_QUERY_TIMEOUT_MS (ProfileConfig::Hid.atkQueryTimeoutMs)
#define ATK_FAR_DISTANCE_READ_TIMEOUT_MS (ProfileConfig::Hid.atkFarDistanceReadTimeoutMs)
#define ATK_FAR_DISTANCE_WRITE_TIMEOUT_MS (ProfileConfig::Hid.atkFarDistanceWriteTimeoutMs)
#define ATK_SWITCH_CONFIG_TIMEOUT_MS (ProfileConfig::Hid.atkSwitchConfigTimeoutMs)
#define ATK_SWITCH_CONFIG_READBACK_TIMEOUT_MS (ProfileConfig::Hid.atkSwitchConfigReadbackTimeoutMs)
#define ATK_SWITCH_RATE_READBACK_TIMEOUT_MS (ProfileConfig::Hid.atkSwitchRateReadbackTimeoutMs)
#define ATK_SWITCH_SETTLE_DELAY_MS (ProfileConfig::Hid.atkSwitchSettleDelayMs)
#define ATK_EEPROM_ADDR_RATE (ProfileConfig::Hid.atkEepromRateAddr)
#define ATK_EEPROM_LEN_RATE (ProfileConfig::Hid.atkEepromRateLen)
#define ATK_EEPROM_ADDR_DEBOUNCE (ProfileConfig::Hid.atkEepromDebounceAddr)
#define ATK_EEPROM_LEN_DEBOUNCE (ProfileConfig::Hid.atkEepromDebounceLen)
#define ATK_EEPROM_ADDR_DPI_CLASSIC (ProfileConfig::Hid.atkEepromDpiClassicAddr)
#define ATK_EEPROM_ADDR_DPI_3955 (ProfileConfig::Hid.atkEepromDpi3955Addr)

#define MCHOSE_KEYBOARD_VID (ProfileConfig::Hid.mchoseVendorId)
#define MCHOSE_KEYBOARD_USAGE_PAGE (ProfileConfig::Hid.mchoseUsagePage)
#define MCHOSE_KEYBOARD_USAGE (ProfileConfig::Hid.mchoseUsage)

struct ScopedPreparsed {
    PHIDP_PREPARSED_DATA p = nullptr;
    ~ScopedPreparsed() {
        if (p) {
            HidD_FreePreparsedData(p);
        }
    }
};

struct HidTask {
    std::string action;
    int requestId = 0;
    int config = 0;
    int farValue = 0;
};

std::mutex QueueMutex;
std::condition_variable QueueCv;
std::deque<HidTask> TaskQueue;
std::thread WorkerThread;
std::atomic<bool> StopFlag{false};
HANDLE StopEvent = nullptr;
HANDLE WriteEvent = nullptr;
HANDLE ReadEvent = nullptr;
std::vector<uint8_t> ScratchOutBuf;
std::vector<uint8_t> ScratchInBuf;

std::wstring CachedAtkPath;
std::string CachedAtkName;
uint16_t CachedAtkInLen = 0;
uint16_t CachedAtkOutLen = 0;

std::string LookupAtkSensor(uint8_t cid, uint8_t mid) {
    std::string key = std::to_string((unsigned int)cid) + "," + std::to_string((unsigned int)mid);
    auto it = ProfileConfig::Hid.atkSensorMap.find(key);
    if (it != ProfileConfig::Hid.atkSensorMap.end()) return it->second;
    return "Optical Sensor";
}

std::string LookupAtkRate(uint8_t code) {
    auto it = ProfileConfig::Hid.atkRateMap.find((int)code);
    if (it != ProfileConfig::Hid.atkRateMap.end()) return it->second;
    return std::to_string((unsigned int)code) + "Hz";
}

std::string DeriveAtkConnection(const std::string& productName) {
    if (productName.find("Dongle") != std::string::npos ||
        productName.find("Receiver") != std::string::npos ||
        productName.find("Wireless") != std::string::npos) {
        return "2.4G Wireless";
    }
    return "USB / 2.4G";
}

bool CollectionMatchesUsage(const HIDP_CAPS& caps, PHIDP_PREPARSED_DATA ppd, uint16_t targetPage, uint16_t targetUsage) {
    if (caps.UsagePage == targetPage && caps.Usage == targetUsage) {
        return true;
    }
    if (caps.NumberLinkCollectionNodes > 0 && ppd) {
        ULONG count = caps.NumberLinkCollectionNodes;
        std::vector<HIDP_LINK_COLLECTION_NODE> nodes(count);
        if (HidP_GetLinkCollectionNodes(nodes.data(), &count, ppd) == HIDP_STATUS_SUCCESS) {
            for (ULONG i = 0; i < count; i++) {
                if (nodes[i].LinkUsagePage == targetPage && nodes[i].LinkUsage == targetUsage) {
                    return true;
                }
            }
        }
    }
    return false;
}

std::string ReadHidProductName(HANDLE hDev) {
    wchar_t buf[MAX_PATH]{};
    if (!HidD_GetProductString(hDev, buf, (ULONG)sizeof(buf))) {
        return std::string();
    }
    std::string utf8 = WideToUtf8(std::wstring(buf));
    TrimAscii(utf8);
    return utf8;
}

template <typename Fn>
bool ForEachHidInterface(uint16_t vendorId, Fn&& fn) {
    if (vendorId == 0) return true;
    GUID hidGuid{};
    HidD_GetHidGuid(&hidGuid);
    ScopedDevInfoSet devInfo{ SetupDiGetClassDevsW(&hidGuid, nullptr, nullptr, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE) };
    if (devInfo.h == INVALID_HANDLE_VALUE) {
        return false;
    }

    std::vector<uint8_t> detailBuf;
    SP_DEVICE_INTERFACE_DATA did{};
    did.cbSize = sizeof(did);
    for (DWORD idx = 0; SetupDiEnumDeviceInterfaces(devInfo.h, nullptr, &hidGuid, idx, &did); idx++) {
        DWORD reqSize = 0;
        SetupDiGetDeviceInterfaceDetailW(devInfo.h, &did, nullptr, 0, &reqSize, nullptr);
        if (reqSize == 0) continue;

        if (detailBuf.size() < reqSize) detailBuf.resize(reqSize);
        std::memset(detailBuf.data(), 0, reqSize);
        auto* detail = reinterpret_cast<SP_DEVICE_INTERFACE_DETAIL_DATA_W*>(detailBuf.data());
        detail->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W);
        if (!SetupDiGetDeviceInterfaceDetailW(devInfo.h, &did, detail, reqSize, nullptr, nullptr)) continue;

        ScopedWinHandle hMeta{ CreateFileW(detail->DevicePath, 0, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr) };
        if (hMeta.h == INVALID_HANDLE_VALUE) continue;

        HIDD_ATTRIBUTES attr{};
        attr.Size = sizeof(attr);
        if (!HidD_GetAttributes(hMeta.h, &attr) || attr.VendorID != vendorId) continue;

        if (!fn(detail->DevicePath, hMeta.h)) break;
    }
    return true;
}

void ClearCachedAtkInterface() {
    CachedAtkPath.clear();
    CachedAtkName.clear();
    CachedAtkInLen = 0;
    CachedAtkOutLen = 0;
}

bool OpenAtkDevice(HANDLE& outHandle, uint16_t& outInLen, uint16_t& outOutLen, std::string& outName, bool& outOpenFailed) {
    outHandle = INVALID_HANDLE_VALUE;
    outOpenFailed = false;

    if (!CachedAtkPath.empty() && CachedAtkInLen >= (uint16_t)(1 + ATK_PACKET_SIZE) && CachedAtkOutLen >= (uint16_t)(1 + ATK_PACKET_SIZE)) {
        HANDLE hCached = CreateFileW(
            CachedAtkPath.c_str(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            nullptr,
            OPEN_EXISTING,
            FILE_FLAG_OVERLAPPED,
            nullptr);
        if (hCached != INVALID_HANDLE_VALUE) {
            outHandle = hCached;
            outInLen = CachedAtkInLen;
            outOutLen = CachedAtkOutLen;
            outName = CachedAtkName;
            return true;
        }
        ClearCachedAtkInterface();
    }

    bool found = false;
    bool enumOk = ForEachHidInterface(ATK_VENDOR_ID, [&](const wchar_t* devicePath, HANDLE hMeta) {
        PHIDP_PREPARSED_DATA ppdRaw = nullptr;
        if (!HidD_GetPreparsedData(hMeta, &ppdRaw)) return true;
        ScopedPreparsed ppd{ ppdRaw };

        HIDP_CAPS caps{};
        if (HidP_GetCaps(ppd.p, &caps) != HIDP_STATUS_SUCCESS) return true;
        if (!CollectionMatchesUsage(caps, ppd.p, ATK_USAGE_PAGE, ATK_USAGE)) return true;
        if (caps.InputReportByteLength < (USHORT)(1 + ATK_PACKET_SIZE) ||
            caps.OutputReportByteLength < (USHORT)(1 + ATK_PACKET_SIZE)) {
            return true;
        }

        std::string prodName = ReadHidProductName(hMeta);
        ScopedWinHandle hRw{ CreateFileW(
            devicePath,
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            nullptr,
            OPEN_EXISTING,
            FILE_FLAG_OVERLAPPED,
            nullptr) };
        if (hRw.h == INVALID_HANDLE_VALUE) {
            outOpenFailed = true;
            return false;
        }

        CachedAtkPath = devicePath;
        CachedAtkName = prodName;
        CachedAtkInLen = caps.InputReportByteLength;
        CachedAtkOutLen = caps.OutputReportByteLength;

        outHandle = hRw.release();
        outInLen = CachedAtkInLen;
        outOutLen = CachedAtkOutLen;
        outName = CachedAtkName;
        found = true;
        return false;
    });
    if (!enumOk) {
        outOpenFailed = true;
        return false;
    }
    return found;
}

DWORD WaitForIoOrStop(HANDLE ioEvent, DWORD timeoutMs) {
    HANDLE waits[2] = { ioEvent, StopEvent };
    return WaitForMultipleObjects(StopEvent ? 2 : 1, waits, FALSE, timeoutMs);
}

BOOL CancelAndDrainIo(HANDLE hDev, OVERLAPPED* ov, DWORD& bytes) {
    CancelIoEx(hDev, ov);
    return GetOverlappedResult(hDev, ov, &bytes, TRUE);
}

bool SendAtkCommand(
    HANDLE hDev,
    uint16_t inLen,
    uint16_t outLen,
    uint8_t commandId,
    uint16_t address,
    uint8_t dataLen,
    const uint8_t* payloadBytes,
    size_t payloadCount,
    DWORD timeoutMs,
    std::vector<uint8_t>& outPayload,
    bool& outIoFailed)
{
    outIoFailed = false;
    outPayload.clear();
    if (hDev == INVALID_HANDLE_VALUE || StopFlag.load()) return false;
    if (ATK_PACKET_SIZE < 16 || inLen < (uint16_t)(1 + ATK_PACKET_SIZE) || outLen < (uint16_t)(1 + ATK_PACKET_SIZE)) {
        outIoFailed = true;
        return false;
    }

    std::vector<uint8_t> pkt(ATK_PACKET_SIZE, 0);
    pkt[0] = commandId;
    pkt[1] = 0;
    pkt[2] = (uint8_t)((address >> 8) & 0xFF);
    pkt[3] = (uint8_t)(address & 0xFF);
    pkt[4] = dataLen;
    if (payloadBytes && payloadCount > 0) {
        size_t n = std::min<size_t>(payloadCount, 10);
        std::memcpy(&pkt[5], payloadBytes, n);
    }
    const size_t checksumIdx = pkt.size() - 1;
    uint32_t sum = ATK_REPORT_ID;
    for (size_t i = 0; i < checksumIdx; i++) {
        sum += pkt[i];
    }
    pkt[checksumIdx] = (uint8_t)((ATK_CHECKSUM_BASE - (sum & 0xFFu)) & 0xFFu);

    ScratchOutBuf.assign(outLen, 0);
    ScratchOutBuf[0] = ATK_REPORT_ID;
    std::memcpy(&ScratchOutBuf[1], pkt.data(), pkt.size());

    if (!WriteEvent) WriteEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!ReadEvent) ReadEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!WriteEvent || !ReadEvent) {
        outIoFailed = true;
        return false;
    }
    ResetEvent(WriteEvent);
    ResetEvent(ReadEvent);

    HidD_FlushQueue(hDev);
    const ULONGLONG deadline = GetTickCount64() + (ULONGLONG)timeoutMs;

    ScratchInBuf.assign(inLen, 0);
    OVERLAPPED ovRead{};
    ovRead.hEvent = ReadEvent;
    DWORD readBytes = 0;
    bool readPending = false;
    bool readComplete = false;
    if (ReadFile(hDev, ScratchInBuf.data(), (DWORD)ScratchInBuf.size(), &readBytes, &ovRead)) {
        readComplete = true;
    } else if (GetLastError() == ERROR_IO_PENDING) {
        readPending = true;
    } else {
        outIoFailed = true;
        return false;
    }

    OVERLAPPED ovWrite{};
    ovWrite.hEvent = WriteEvent;
    DWORD written = 0;
    if (!WriteFile(hDev, ScratchOutBuf.data(), (DWORD)ScratchOutBuf.size(), &written, &ovWrite)) {
        if (GetLastError() == ERROR_IO_PENDING) {
            ULONGLONG now = GetTickCount64();
            DWORD rem = (now < deadline) ? (DWORD)(deadline - now) : 1;
            DWORD wWait = WaitForIoOrStop(ovWrite.hEvent, rem);
            if (wWait != WAIT_OBJECT_0 || !GetOverlappedResult(hDev, &ovWrite, &written, FALSE)) {
                CancelAndDrainIo(hDev, &ovWrite, written);
                if (readPending) CancelAndDrainIo(hDev, &ovRead, readBytes);
                if (wWait == WAIT_FAILED || wWait == WAIT_OBJECT_0) outIoFailed = true;
                return false;
            }
        } else {
            if (readPending) CancelAndDrainIo(hDev, &ovRead, readBytes);
            outIoFailed = true;
            return false;
        }
    }

    while (!StopFlag.load()) {
        if (readComplete) {
            if (readBytes >= 7 && ScratchInBuf[0] == ATK_REPORT_ID && ScratchInBuf[1] == commandId) {
                outPayload.assign(ScratchInBuf.begin() + 1, ScratchInBuf.begin() + readBytes);
                return true;
            }
            readComplete = false;
            readPending = false;
            if (GetTickCount64() >= deadline) return false;
            ResetEvent(ReadEvent);
            std::memset(&ovRead, 0, sizeof(ovRead));
            ovRead.hEvent = ReadEvent;
            std::memset(ScratchInBuf.data(), 0, ScratchInBuf.size());
            readBytes = 0;
            if (ReadFile(hDev, ScratchInBuf.data(), (DWORD)ScratchInBuf.size(), &readBytes, &ovRead)) {
                readComplete = true;
                continue;
            } else if (GetLastError() == ERROR_IO_PENDING) {
                readPending = true;
            } else {
                outIoFailed = true;
                return false;
            }
        }

        if (!readPending) break;
        ULONGLONG now = GetTickCount64();
        if (now >= deadline) {
            CancelAndDrainIo(hDev, &ovRead, readBytes);
            return false;
        }
        DWORD rWait = WaitForIoOrStop(ovRead.hEvent, (DWORD)(deadline - now));
        if (rWait == WAIT_OBJECT_0) {
            if (GetOverlappedResult(hDev, &ovRead, &readBytes, FALSE)) {
                readPending = false;
                readComplete = true;
            } else {
                outIoFailed = true;
                return false;
            }
        } else {
            BOOL gotLate = CancelAndDrainIo(hDev, &ovRead, readBytes);
            readPending = false;
            if (rWait == WAIT_OBJECT_0 + 1) return false;
            if (rWait == WAIT_TIMEOUT && gotLate && readBytes >= 7 && ScratchInBuf[0] == ATK_REPORT_ID && ScratchInBuf[1] == commandId) {
                outPayload.assign(ScratchInBuf.begin() + 1, ScratchInBuf.begin() + readBytes);
                return true;
            }
            if (rWait == WAIT_FAILED) outIoFailed = true;
            return false;
        }
    }

    if (readPending) CancelAndDrainIo(hDev, &ovRead, readBytes);
    return false;
}

std::string FormatDpiPair(int xVal, int yVal) {
    if (xVal > 0 && xVal < 50000) {
        if (yVal > 0 && yVal < 50000 && xVal != yVal) {
            return std::to_string(xVal) + "x" + std::to_string(yVal) + " DPI";
        }
        return std::to_string(xVal) + " DPI";
    }
    return std::string();
}

std::string DecodeAtkDpi(uint8_t xDpi, uint8_t yDpi, uint8_t dpiEx, const std::string& sensor) {
    int a = (dpiEx & 12) >> 2;
    int s = (dpiEx & 192) >> 6;
    int o = (int)xDpi | (a << 8);
    int g = (int)yDpi | (s << 8);

    int xVal = 0;
    int yVal = 0;
    if (ContainsCaseInsensitive(sensor, "ULTRA")) {
        const int ze = 10050;
        int l = dpiEx & 2;
        int h = dpiEx & 32;
        xVal = l ? (o * 50 + ze) : ((o + 1) * 10);
        yVal = h ? (g * 50 + ze) : ((g + 1) * 10);
        if (dpiEx & 1) xVal *= 2;
        if (dpiEx & 16) yVal *= 2;
    } else if (ContainsCaseInsensitive(sensor, "CORE26K")) {
        int multX = (dpiEx & 2) ? 100 : 50;
        int multY = (dpiEx & 32) ? 100 : 50;
        xVal = (o + 1) * multX * ((dpiEx & 1) ? 2 : 1);
        yVal = (g + 1) * multY * ((dpiEx & 16) ? 2 : 1);
    } else {
        xVal = (o + 1) * 50 * ((dpiEx & 1) ? 2 : 1);
        yVal = (g + 1) * 50 * ((dpiEx & 16) ? 2 : 1);
    }

    return FormatDpiPair(xVal, yVal);
}

std::string FetchAtkDpi(HANDLE hDev, uint16_t inLen, uint16_t outLen, int activeStage, const std::string& sensor) {
    if (hDev == INVALID_HANDLE_VALUE || activeStage < 0) return std::string();
    std::vector<uint8_t> resp;
    bool ioFailed = false;

    if (sensor.find("3955") != std::string::npos) {
        uint16_t addr3955 = (uint16_t)(ATK_EEPROM_ADDR_DPI_3955 + activeStage * 6);
        if (SendAtkCommand(hDev, inLen, outLen, ATK_CMD_EEPROM_READ, addr3955, 6, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed) &&
            resp.size() >= 11) {
            int m = (int)resp[5] | ((int)resp[6] << 8);
            int w = (int)resp[7] | ((int)resp[8] << 8);
            int g = (int)resp[9];
            int b = ((g & 1) != 0) ? 2 : 1;
            int D = ((g & 16) != 0) ? 2 : 1;
            std::string formatted = FormatDpiPair((m + 1) * b, (w + 1) * D);
            if (!formatted.empty()) return formatted;
        }
    }

    uint16_t dpiAddr = (uint16_t)(ATK_EEPROM_ADDR_DPI_CLASSIC + (activeStage / 2) * 8);
    if (SendAtkCommand(hDev, inLen, outLen, ATK_CMD_EEPROM_READ, dpiAddr, 8, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 13) {
        size_t stageOffset = (size_t)((activeStage % 2) * 4);
        return DecodeAtkDpi(resp[5 + stageOffset], resp[5 + stageOffset + 1], resp[5 + stageOffset + 2], sensor);
    }
    return std::string();
}

int ReadAtkFarDistance(HANDLE hDev, uint16_t inLen, uint16_t outLen) {
    std::vector<uint8_t> resp;
    bool ioFailed = false;
    if (SendAtkCommand(hDev, inLen, outLen, ATK_CMD_GET_FAR_DISTANCE, 0, 0, nullptr, 0, ATK_FAR_DISTANCE_READ_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 6) {
        return (resp[5] == 1) ? 1 : 0;
    }
    return -1;
}

void WriteAtkFarDistanceOnce(HANDLE hDev, uint16_t inLen, uint16_t outLen, int targetVal, bool& outOk, int& outActual, bool* outIoFailed = nullptr) {
    uint8_t val = (uint8_t)(targetVal ? 1 : 0);
    std::vector<uint8_t> resp;
    bool writeIoFailed = false;
    bool writeOk = SendAtkCommand(
        hDev, inLen, outLen, ATK_CMD_SET_FAR_DISTANCE, 0, ATK_FAR_DISTANCE_LEN, &val, 1,
        ATK_FAR_DISTANCE_WRITE_TIMEOUT_MS, resp, writeIoFailed);
    int actual = ReadAtkFarDistance(hDev, inLen, outLen);
    if (outIoFailed) *outIoFailed = writeIoFailed;
    if (actual >= 0) {
        outOk = (actual == (int)val);
        outActual = actual;
    } else {
        outOk = writeOk;
        outActual = writeOk ? (int)val : -1;
    }
}

struct AtkMouseSnapshot {
    bool hasBattery = false;
    int battery = 0;
    std::string voltage;
    bool hasConfig = false;
    int config = 0;
    int farDistance = -1; // -1 = unknown, 0 = false, 1 = true
    std::string name;
    std::string sensor;
    std::string firmware;
    std::string pollingRate;
    std::string stage;
    std::string debounce;
    int motionSync = -1; // -1 = unknown, 0 = false, 1 = true
    std::string dpi;
    std::string connection;
};

void ReadAtkProfileTelemetry(HANDLE hDev, uint16_t inLen, uint16_t outLen, DWORD rateTimeoutMs, AtkMouseSnapshot& snap) {
    std::vector<uint8_t> resp;
    bool ioFailed = false;
    int activeStage = 0;

    if (SendAtkCommand(hDev, inLen, outLen, ATK_CMD_EEPROM_READ, ATK_EEPROM_ADDR_RATE, ATK_EEPROM_LEN_RATE, nullptr, 0, rateTimeoutMs, resp, ioFailed) &&
        resp.size() >= 10) {
        snap.pollingRate = LookupAtkRate(resp[5]);
        int maxDpi = (int)resp[7];
        activeStage = (int)resp[9];
        snap.stage = "Stage " + std::to_string(activeStage + 1) + " / " + std::to_string(maxDpi);
        std::string dpiStr = FetchAtkDpi(hDev, inLen, outLen, activeStage, snap.sensor);
        if (!dpiStr.empty()) snap.dpi = std::move(dpiStr);
    }

    if (SendAtkCommand(hDev, inLen, outLen, ATK_CMD_EEPROM_READ, ATK_EEPROM_ADDR_DEBOUNCE, ATK_EEPROM_LEN_DEBOUNCE, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 8) {
        snap.debounce = std::to_string((unsigned int)resp[5]) + "ms";
        snap.motionSync = (resp[7] == 1) ? 1 : 0;
    }
}

void AppendMouseSnapshotFields(std::string& sb, const AtkMouseSnapshot& snap) {
    if (!snap.name.empty()) {
        sb += ",\"name\":"; AppendEscapedJson(sb, snap.name);
    }
    if (!snap.sensor.empty()) {
        sb += ",\"sensor\":"; AppendEscapedJson(sb, snap.sensor);
    }
    if (snap.hasBattery) {
        sb += ",\"battery\":" + std::to_string(snap.battery);
    }
    if (!snap.voltage.empty()) {
        sb += ",\"voltage\":"; AppendEscapedJson(sb, snap.voltage);
    }
    if (snap.hasConfig) {
        sb += ",\"config\":" + std::to_string(snap.config);
    }
    if (snap.farDistance >= 0) {
        sb += std::string(",\"farDistance\":") + (snap.farDistance == 1 ? "true" : "false");
    }
    if (!snap.firmware.empty()) {
        sb += ",\"firmware\":"; AppendEscapedJson(sb, snap.firmware);
    }
    if (!snap.pollingRate.empty()) {
        sb += ",\"pollingRate\":"; AppendEscapedJson(sb, snap.pollingRate);
    }
    if (!snap.stage.empty()) {
        sb += ",\"stage\":"; AppendEscapedJson(sb, snap.stage);
    }
    if (!snap.debounce.empty()) {
        sb += ",\"debounce\":"; AppendEscapedJson(sb, snap.debounce);
    }
    if (snap.motionSync >= 0) {
        sb += std::string(",\"motionSync\":") + (snap.motionSync == 1 ? "true" : "false");
    }
    if (!snap.dpi.empty()) {
        sb += ",\"dpi\":"; AppendEscapedJson(sb, snap.dpi);
    }
    if (!snap.connection.empty()) {
        sb += ",\"connection\":"; AppendEscapedJson(sb, snap.connection);
    }
}

void BeginHidOkResponse(std::string& sb, int requestId, const char* kind) {
    sb += "{\"hidResponse\":true,\"requestId\":";
    AppendInt(sb, requestId);
    sb += ",\"kind\":"; AppendEscapedJson(sb, kind);
    sb += ",\"nativeOk\":true,\"openFailed\":false,\"interfacePresent\":true,\"paired\":true";
}

std::string ReadAtkSensor(HANDLE hDev, uint16_t inLen, uint16_t outLen, const char* fallback) {
    std::vector<uint8_t> resp;
    bool ioFailed = false;
    if (SendAtkCommand(hDev, inLen, outLen, ATK_CMD_CID_MID, 0, 0, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 7) {
        return LookupAtkSensor(resp[5], resp[6]);
    }
    return fallback ? std::string(fallback) : std::string();
}

void SendSimpleHidError(int requestId, const char* kind, bool openFailed, bool interfacePresent) {
    std::string sb;
    sb.reserve(160);
    sb += "{\"hidResponse\":true,\"requestId\":";
    AppendInt(sb, requestId);
    sb += ",\"kind\":"; AppendEscapedJson(sb, kind);
    sb += ",\"nativeOk\":"; sb += (openFailed ? "false" : "true");
    sb += ",\"openFailed\":"; sb += (openFailed ? "true" : "false");
    sb += ",\"interfacePresent\":"; sb += (interfacePresent ? "true" : "false");
    sb += ",\"paired\":false}";
    SendNativeStdoutJson(sb);
}

void HandleQueryKeyboard(int requestId) {
    bool matched = false;
    std::string matchedName;
    std::string anyVendorName;

    bool enumOk = ForEachHidInterface(MCHOSE_KEYBOARD_VID, [&](const wchar_t*, HANDLE hDev) {
        std::string prod = ReadHidProductName(hDev);
        if (anyVendorName.empty() && !prod.empty()) {
            anyVendorName = prod;
        }

        PHIDP_PREPARSED_DATA ppdRaw = nullptr;
        if (!HidD_GetPreparsedData(hDev, &ppdRaw)) return true;
        ScopedPreparsed ppd{ ppdRaw };

        HIDP_CAPS caps{};
        if (HidP_GetCaps(ppd.p, &caps) != HIDP_STATUS_SUCCESS) return true;
        if (CollectionMatchesUsage(caps, ppd.p, MCHOSE_KEYBOARD_USAGE_PAGE, MCHOSE_KEYBOARD_USAGE)) {
            matched = true;
            if (!prod.empty()) matchedName = prod;
        }
        return true;
    });
    if (!enumOk) {
        SendSimpleHidError(requestId, "keyboard", true, false);
        return;
    }

    if (!matched) {
        SendSimpleHidError(requestId, "keyboard", false, false);
        return;
    }

    std::string finalName = !matchedName.empty() ? matchedName : (!anyVendorName.empty() ? anyVendorName : "USB Keyboard");
    std::string sb;
    sb.reserve(256);
    BeginHidOkResponse(sb, requestId, "keyboard");
    sb += ",\"name\":"; AppendEscapedJson(sb, finalName);
    sb += ",\"layout\":\"60% ANSI (61 Keys)\",\"connection\":\"USB Wired\",\"battery\":\"Wired\"}";
    SendNativeStdoutJson(sb);
}

template <typename Fn>
bool RunWithAtkReprobe(
    int requestId,
    const char* kind,
    ScopedWinHandle& devGuard,
    uint16_t& inLen,
    uint16_t& outLen,
    std::string& prodName,
    Fn&& fn)
{
    HANDLE rawDev = INVALID_HANDLE_VALUE;
    bool openFailed = false;
    bool hadCached = !CachedAtkPath.empty();
    if (!OpenAtkDevice(rawDev, inLen, outLen, prodName, openFailed)) {
        SendSimpleHidError(requestId, kind, openFailed, false);
        return false;
    }
    devGuard.reset(rawDev);

    bool ioFailed = false;
    fn(devGuard.h, inLen, outLen, ioFailed);
    if (ioFailed && hadCached) {
        devGuard.reset();
        ClearCachedAtkInterface();
        if (OpenAtkDevice(rawDev, inLen, outLen, prodName, openFailed)) {
            devGuard.reset(rawDev);
            ioFailed = false;
            fn(devGuard.h, inLen, outLen, ioFailed);
        }
    }
    if (ioFailed) {
        ClearCachedAtkInterface();
        SendSimpleHidError(requestId, kind, true, true);
        return false;
    }
    return true;
}

void HandleQueryMouse(int requestId) {
    ScopedWinHandle devGuard;
    uint16_t inLen = 0, outLen = 0;
    std::string prodName;
    std::vector<uint8_t> resp;
    bool gotBattery = false;

    // 1. Fail-fast Reachability & Battery Level / Voltage (cmd: 4)
    if (!RunWithAtkReprobe(requestId, "mouse", devGuard, inLen, outLen, prodName, [&](HANDLE h, uint16_t il, uint16_t ol, bool& ioFailed) {
        gotBattery = SendAtkCommand(h, il, ol, ATK_CMD_BATTERY, 0, 0, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed);
    })) {
        return;
    }

    if (!gotBattery || resp.size() < 6) {
        SendSimpleHidError(requestId, "mouse", false, true);
        return;
    }

    AtkMouseSnapshot snap;
    snap.hasBattery = true;
    snap.battery = (int)resp[5];
    if (resp.size() >= 9) {
        int mv = ((int)resp[7] << 8) | (int)resp[8];
        if (mv > 2000 && mv < 5000) {
            char vBuf[16];
            std::snprintf(vBuf, sizeof(vBuf), "%.2f", mv / 1000.0);
            snap.voltage = vBuf;
        }
    }

    // 2. Active Config (cmd: 14 / 0x0E)
    bool ioFailed = false;
    if (SendAtkCommand(devGuard.h, inLen, outLen, ATK_CMD_GET_CONFIG, 0, 0, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 6) {
        snap.hasConfig = true;
        snap.config = (int)resp[5];
    }

    // 2b. Ultra Long Range / FarDistanceMode (cmd: 0x17)
    snap.farDistance = ReadAtkFarDistance(devGuard.h, inLen, outLen);

    // 3. Model & Sensor via CID/MID (cmd: 16)
    snap.sensor = ReadAtkSensor(devGuard.h, inLen, outLen, "Optical Sensor");
    snap.name = !prodName.empty() ? prodName : (!ProfileConfig::Hid.atkDefaultFallbackName.empty() ? ProfileConfig::Hid.atkDefaultFallbackName : "Mouse");

    // 4. Firmware Version (cmd: 18)
    if (SendAtkCommand(devGuard.h, inLen, outLen, ATK_CMD_FIRMWARE, 0, 0, nullptr, 0, ATK_QUERY_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 7) {
        char fBuf[32];
        std::snprintf(fBuf, sizeof(fBuf), "v%u.%02x", (unsigned int)resp[5], (unsigned int)resp[6]);
        snap.firmware = fBuf;
    }

    // 5-7. Rate, Stage, DPI, Debounce, MotionSync
    ReadAtkProfileTelemetry(devGuard.h, inLen, outLen, ATK_QUERY_TIMEOUT_MS, snap);
    snap.connection = DeriveAtkConnection(prodName);

    std::string sb;
    sb.reserve(512);
    BeginHidOkResponse(sb, requestId, "mouse");
    AppendMouseSnapshotFields(sb, snap);
    sb.push_back('}');
    SendNativeStdoutJson(sb);
}

void HandleSwitchConfig(int requestId, int targetConfig) {
    ScopedWinHandle devGuard;
    uint16_t inLen = 0, outLen = 0;
    std::string prodName;
    std::vector<uint8_t> resp;
    uint8_t cfgByte = (uint8_t)(targetConfig & 0xFF);

    if (!RunWithAtkReprobe(requestId, "mouse_switch", devGuard, inLen, outLen, prodName, [&](HANDLE h, uint16_t il, uint16_t ol, bool& ioFailed) {
        Sleep(ATK_SWITCH_SETTLE_DELAY_MS);
        SendAtkCommand(h, il, ol, ATK_CMD_SET_CONFIG, 0, 1, &cfgByte, 1, ATK_SWITCH_CONFIG_TIMEOUT_MS, resp, ioFailed);
    })) {
        return;
    }

    AtkMouseSnapshot snap;
    if (!prodName.empty()) {
        snap.name = prodName;
        snap.connection = DeriveAtkConnection(prodName);
    }
    snap.hasConfig = true;
    bool ioFailed = false;
    if (SendAtkCommand(devGuard.h, inLen, outLen, ATK_CMD_GET_CONFIG, 0, 0, nullptr, 0, ATK_SWITCH_CONFIG_READBACK_TIMEOUT_MS, resp, ioFailed) &&
        resp.size() >= 6) {
        snap.config = (int)resp[5];
    } else {
        snap.config = targetConfig;
    }

    int expectedFar = (snap.config == ATK_GAMING_CONFIG_INDEX) ? 1 : 0;
    bool farOk = false;
    int farActual = -1;
    WriteAtkFarDistanceOnce(devGuard.h, inLen, outLen, expectedFar, farOk, farActual);
    snap.farDistance = (farActual >= 0) ? farActual : expectedFar;

    snap.sensor = ReadAtkSensor(devGuard.h, inLen, outLen, nullptr);
    ReadAtkProfileTelemetry(devGuard.h, inLen, outLen, ATK_SWITCH_RATE_READBACK_TIMEOUT_MS, snap);

    std::string sb;
    sb.reserve(512);
    BeginHidOkResponse(sb, requestId, "mouse_switch");
    sb += std::string(",\"farOk\":") + (farOk ? "true" : "false");
    sb += ",\"farActual\":";
    AppendInt(sb, farActual);
    AppendMouseSnapshotFields(sb, snap);
    sb.push_back('}');
    SendNativeStdoutJson(sb);
}

void HandleSetFarDistance(int requestId, int farValue) {
    ScopedWinHandle devGuard;
    uint16_t inLen = 0, outLen = 0;
    std::string prodName;
    bool ok = false;
    int actual = -1;

    if (!RunWithAtkReprobe(requestId, "mouse_far", devGuard, inLen, outLen, prodName, [&](HANDLE h, uint16_t il, uint16_t ol, bool& ioFailed) {
        WriteAtkFarDistanceOnce(h, il, ol, farValue, ok, actual, &ioFailed);
    })) {
        return;
    }

    std::string sb;
    sb.reserve(256);
    BeginHidOkResponse(sb, requestId, "mouse_far");
    sb += std::string(",\"ok\":") + (ok ? "true" : "false");
    sb += ",\"actual\":";
    AppendInt(sb, actual);
    sb.push_back('}');
    SendNativeStdoutJson(sb);
}

void StartWorker() {
    StopFlag.store(false);
    if (!StopEvent) {
        StopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    } else {
        ResetEvent(StopEvent);
    }
    WorkerThread = std::thread([]() {
        while (!StopFlag.load()) {
            HidTask task;
            {
                std::unique_lock<std::mutex> lock(QueueMutex);
                QueueCv.wait(lock, []() { return StopFlag.load() || !TaskQueue.empty(); });
                if (StopFlag.load()) break;
                task = std::move(TaskQueue.front());
                TaskQueue.pop_front();
            }
            if (task.action == "hid_query_keyboard") {
                HandleQueryKeyboard(task.requestId);
            } else if (task.action == "hid_query_mouse") {
                HandleQueryMouse(task.requestId);
            } else if (task.action == "hid_switch_mouse_config") {
                HandleSwitchConfig(task.requestId, task.config);
            } else if (task.action == "hid_set_mouse_far_distance") {
                HandleSetFarDistance(task.requestId, task.farValue);
            }
        }
    });
}

void EnqueueCommand(const std::string& action, const std::string& json) {
    HidTask task;
    task.action = action;
    task.requestId = ExtractJsonInt(json, "requestId", 0);
    task.config = ExtractJsonInt(json, "config", 0);
    task.farValue = ExtractJsonInt(json, "value", 0);
    {
        std::lock_guard<std::mutex> lock(QueueMutex);
        TaskQueue.push_back(std::move(task));
    }
    QueueCv.notify_one();
}

void SignalStop() {
    StopFlag.store(true);
    if (StopEvent) SetEvent(StopEvent);
    QueueCv.notify_all();
}

void Shutdown() {
    SignalStop();
    if (WorkerThread.joinable()) {
        WorkerThread.join();
    }
    if (StopEvent) {
        CloseHandle(StopEvent);
        StopEvent = nullptr;
    }
    if (WriteEvent) {
        CloseHandle(WriteEvent);
        WriteEvent = nullptr;
    }
    if (ReadEvent) {
        CloseHandle(ReadEvent);
        ReadEvent = nullptr;
    }
    ScratchOutBuf.clear();
    ScratchInBuf.clear();
    ClearCachedAtkInterface();
}

} // namespace HidHost

// ============================================================================
// NVML Dynamic GPU Host (0ms per-sample latency)
// ============================================================================
namespace NvmlHost {

#pragma pack(push, 8)
struct NvmlUtilization {
    unsigned int gpu;
    unsigned int memory;
};
struct NvmlMemory {
    unsigned long long total;
    unsigned long long free;
    unsigned long long used;
};
#pragma pack(pop)

using NvmlInitFn = int (*)();
using NvmlShutdownFn = int (*)();
using NvmlGetCountFn = int (*)(unsigned int*);
using NvmlGetHandleFn = int (*)(unsigned int, void**);
using NvmlGetTempFn = int (*)(void*, unsigned int, unsigned int*);
using NvmlGetPowerFn = int (*)(void*, unsigned int*);
using NvmlGetUtilFn = int (*)(void*, NvmlUtilization*);
using NvmlGetMemFn = int (*)(void*, NvmlMemory*);
using NvmlGetClockFn = int (*)(void*, unsigned int, unsigned int*);
using NvmlGetPStateFn = int (*)(void*, unsigned int*);
using NvmlGetThrottleFn = int (*)(void*, unsigned long long*);

NvmlInitFn Init = nullptr;
NvmlShutdownFn Shutdown = nullptr;
NvmlGetCountFn GetDeviceCount = nullptr;
NvmlGetHandleFn GetHandleByIndex = nullptr;
NvmlGetTempFn GetTemperature = nullptr;
NvmlGetPowerFn GetPowerUsage = nullptr;
NvmlGetUtilFn GetUtilizationRates = nullptr;
NvmlGetMemFn GetMemoryInfo = nullptr;
NvmlGetClockFn GetClockInfo = nullptr;
NvmlGetPStateFn GetPerformanceState = nullptr;
NvmlGetThrottleFn GetClocksThrottleReasons = nullptr;

std::atomic<bool> IsReady{false};
HMODULE ModuleHandle = nullptr;
void* DeviceHandle = nullptr;
HANDLE ReadyEvent = nullptr;
std::thread InitThread;

void StartInitAsync(std::wstring dllPath) {
    if (!ReadyEvent) ReadyEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    InitThread = std::thread([path = std::move(dllPath)]() {
        HMODULE hMod = LoadLibraryW(path.c_str());
        if (hMod) {
            ModuleHandle = hMod;
            auto pInit = (NvmlInitFn)GetProcAddress(hMod, "nvmlInit_v2");
            if (!pInit) pInit = (NvmlInitFn)GetProcAddress(hMod, "nvmlInit");
            if (pInit) {
                Init = pInit;
                Shutdown = (NvmlShutdownFn)GetProcAddress(hMod, "nvmlShutdown");
                auto pCnt = (NvmlGetCountFn)GetProcAddress(hMod, "nvmlDeviceGetCount_v2");
                if (!pCnt) pCnt = (NvmlGetCountFn)GetProcAddress(hMod, "nvmlDeviceGetCount");
                GetDeviceCount = pCnt;
                auto pHdl = (NvmlGetHandleFn)GetProcAddress(hMod, "nvmlDeviceGetHandleByIndex_v2");
                if (!pHdl) pHdl = (NvmlGetHandleFn)GetProcAddress(hMod, "nvmlDeviceGetHandleByIndex");
                GetHandleByIndex = pHdl;
                GetTemperature = (NvmlGetTempFn)GetProcAddress(hMod, "nvmlDeviceGetTemperature");
                GetPowerUsage = (NvmlGetPowerFn)GetProcAddress(hMod, "nvmlDeviceGetPowerUsage");
                GetUtilizationRates = (NvmlGetUtilFn)GetProcAddress(hMod, "nvmlDeviceGetUtilizationRates");
                GetMemoryInfo = (NvmlGetMemFn)GetProcAddress(hMod, "nvmlDeviceGetMemoryInfo");
                GetClockInfo = (NvmlGetClockFn)GetProcAddress(hMod, "nvmlDeviceGetClockInfo");
                GetPerformanceState = (NvmlGetPStateFn)GetProcAddress(hMod, "nvmlDeviceGetPerformanceState");
                GetClocksThrottleReasons = (NvmlGetThrottleFn)GetProcAddress(hMod, "nvmlDeviceGetCurrentClocksThrottleReasons");
                if (Init() == 0 && GetHandleByIndex) {
                    unsigned int count = 1;
                    if (GetDeviceCount && GetDeviceCount(&count) == 0 && count > 0) {
                        void* bestHandle = nullptr;
                        unsigned long long bestMem = 0;
                        for (unsigned int i = 0; i < count; i++) {
                            void* hCand = nullptr;
                            if (GetHandleByIndex(i, &hCand) != 0 || !hCand) continue;
                            if (!bestHandle) {
                                bestHandle = hCand;
                            }
                            if (GetMemoryInfo) {
                                NvmlMemory mem{};
                                if (GetMemoryInfo(hCand, &mem) == 0 && mem.total > bestMem) {
                                    bestMem = mem.total;
                                    bestHandle = hCand;
                                }
                            }
                        }
                        if (bestHandle) {
                            DeviceHandle = bestHandle;
                            IsReady.store(true);
                        }
                    } else if (GetHandleByIndex(0, &DeviceHandle) == 0 && DeviceHandle) {
                        IsReady.store(true);
                    }
                }
            }
        }
        SetEvent(ReadyEvent);
    });
}

void WaitShutdown() {
    if (InitThread.joinable()) InitThread.join();
    if (IsReady.load() && Shutdown) {
        Shutdown();
        IsReady.store(false);
    }
    if (ModuleHandle) {
        FreeLibrary(ModuleHandle);
        ModuleHandle = nullptr;
    }
}

} // namespace NvmlHost

// ============================================================================
// Non-NVIDIA GPU Telemetry Fallback (DXGI Adapter + PDH GPU Counters)
// ============================================================================
namespace DxgiPdhGpuHost {

using CreateDXGIFactory1Fn = HRESULT (WINAPI *)(REFIID, void**);

std::mutex GpuMutex;
std::atomic<bool> IsInitialized{false};
std::atomic<bool> InitAttempted{false};
double TotalDedicatedBytes = 0.0;
std::wstring AdapterLuidSubstr;
PDH_HQUERY Query = nullptr;
std::vector<PDH_HCOUNTER> UtilCounters;
std::vector<PDH_HCOUNTER> DedMemCounters;

void EnsureInit() {
    if (InitAttempted.load()) return;
    std::lock_guard<std::mutex> lock(GpuMutex);
    if (InitAttempted.load()) return;
    InitAttempted.store(true);

    HMODULE hDxgi = LoadLibraryW(L"dxgi.dll");
    if (hDxgi) {
        auto pCreate = reinterpret_cast<CreateDXGIFactory1Fn>(GetProcAddress(hDxgi, "CreateDXGIFactory1"));
        if (pCreate) {
            IDXGIFactory1* factory = nullptr;
            if (SUCCEEDED(pCreate(__uuidof(IDXGIFactory1), reinterpret_cast<void**>(&factory))) && factory) {
                SIZE_T bestDed = 0;
                LUID bestLuid{};
                bool foundAdapter = false;
                for (UINT i = 0; ; i++) {
                    IDXGIAdapter1* adapter = nullptr;
                    if (factory->EnumAdapters1(i, &adapter) == DXGI_ERROR_NOT_FOUND || !adapter) break;
                    DXGI_ADAPTER_DESC1 desc{};
                    if (SUCCEEDED(adapter->GetDesc1(&desc))) {
                        if ((desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) == 0) {
                            if (!foundAdapter || desc.DedicatedVideoMemory > bestDed) {
                                foundAdapter = true;
                                bestDed = desc.DedicatedVideoMemory;
                                bestLuid = desc.AdapterLuid;
                            }
                        }
                    }
                    adapter->Release();
                }
                factory->Release();
                if (foundAdapter) {
                    TotalDedicatedBytes = (double)bestDed;
                    wchar_t luidBuf[64]{};
                    std::swprintf(luidBuf, 64, L"luid_0x%08x_0x%08x", (unsigned int)bestLuid.HighPart, (unsigned int)bestLuid.LowPart);
                    AdapterLuidSubstr = luidBuf;
                }
            }
        }
        FreeLibrary(hDxgi);
    }

    PDH_HQUERY q = nullptr;
    if (PdhOpenQueryW(nullptr, 0, &q) == ERROR_SUCCESS) {
        auto expandAndAdd = [&](const wchar_t* pattern, std::vector<PDH_HCOUNTER>& dst, bool filterByLuid) {
            DWORD bufLen = 0;
            PdhExpandWildCardPathW(nullptr, pattern, nullptr, &bufLen, 0);
            if (bufLen == 0) return;
            std::vector<wchar_t> paths(bufLen, L'\0');
            if (PdhExpandWildCardPathW(nullptr, pattern, paths.data(), &bufLen, 0) != ERROR_SUCCESS) return;
            const wchar_t* p = paths.data();
            while (*p) {
                std::wstring inst(p);
                p += inst.size() + 1;
                if (filterByLuid && !AdapterLuidSubstr.empty()) {
                    std::wstring lowerInst = inst;
                    std::transform(lowerInst.begin(), lowerInst.end(), lowerInst.begin(), ::towlower);
                    if (lowerInst.find(AdapterLuidSubstr) == std::wstring::npos) continue;
                }
                PDH_HCOUNTER h = nullptr;
                if (PdhAddEnglishCounterW(q, inst.c_str(), 0, &h) == ERROR_SUCCESS && h) {
                    dst.push_back(h);
                }
            }
        };

        expandAndAdd(L"\\GPU Engine(*engtype_3D*)\\Utilization Percentage", UtilCounters, true);
        expandAndAdd(L"\\GPU Adapter Memory(*)\\Dedicated Usage", DedMemCounters, true);
        if (!UtilCounters.empty() || !DedMemCounters.empty()) {
            PdhCollectQueryData(q);
            Query = q;
            IsInitialized.store(true);
        } else {
            PdhCloseQuery(q);
        }
    }
}

bool Sample(int& outGpuLoad, double& outVramUsedGB, double& outVramTotalGB, int& outVramPct) {
    outGpuLoad = 0;
    outVramUsedGB = 0.0;
    outVramTotalGB = (TotalDedicatedBytes > 0.0) ? BytesToRoundedGB((uint64_t)TotalDedicatedBytes) : 0.0;
    outVramPct = 0;
    if (!IsInitialized.load()) return TotalDedicatedBytes > 0.0;

    std::lock_guard<std::mutex> lock(GpuMutex);
    if (!Query) return TotalDedicatedBytes > 0.0;
    if (PdhCollectQueryData(Query) != ERROR_SUCCESS) return TotalDedicatedBytes > 0.0;

    double utilSum = 0.0;
    for (PDH_HCOUNTER h : UtilCounters) {
        PDH_FMT_COUNTERVALUE v{};
        if (PdhGetFormattedCounterValue(h, PDH_FMT_DOUBLE, nullptr, &v) == ERROR_SUCCESS && v.CStatus == 0 && v.doubleValue > 0.0) {
            utilSum += v.doubleValue;
        }
    }
    outGpuLoad = std::min(100, (int)std::round(utilSum));

    double dedSum = 0.0;
    for (PDH_HCOUNTER h : DedMemCounters) {
        PDH_FMT_COUNTERVALUE v{};
        if (PdhGetFormattedCounterValue(h, PDH_FMT_DOUBLE, nullptr, &v) == ERROR_SUCCESS && v.CStatus == 0 && v.doubleValue > 0.0) {
            dedSum += v.doubleValue;
        }
    }
    if (dedSum > 0.0) {
        outVramUsedGB = BytesToRoundedGB((uint64_t)dedSum);
        if (TotalDedicatedBytes > 0.0) {
            outVramPct = std::min(100, (int)std::round((dedSum / TotalDedicatedBytes) * 100.0));
        }
    }
    return true;
}

void Shutdown() {
    std::lock_guard<std::mutex> lock(GpuMutex);
    IsInitialized.store(false);
    UtilCounters.clear();
    DedMemCounters.clear();
    if (Query) {
        PdhCloseQuery(Query);
        Query = nullptr;
    }
}

} // namespace DxgiPdhGpuHost

// ============================================================================
// Direct Kernel EMI RAPL Host
// ============================================================================
namespace EmiHost {

constexpr DWORD IOCTL_EMI_GET_VERSION = 0x224000u;
constexpr DWORD IOCTL_EMI_GET_METADATA_SIZE = 0x224004u;
constexpr DWORD IOCTL_EMI_GET_METADATA = 0x224008u;
constexpr DWORD IOCTL_EMI_GET_MEASUREMENT = 0x22400Cu;
constexpr double PICOWATT_HOURS_PER_100NS_TO_WATTS = 0.036;

struct ChannelState {
    int idx = -1;
    uint64_t prevE = 0;
    uint64_t prevT = 0;
};

std::atomic<bool> IsReady{false};
HANDLE ReadyEvent = nullptr;
std::mutex EmiMutex;
HANDLE DeviceHandle = INVALID_HANDLE_VALUE;
std::vector<uint8_t> MeasBuffer;
std::vector<ChannelState> PkgChannels;
std::vector<ChannelState> Pp1Channels;
std::thread InitThread;

bool EndsWithW(const std::wstring& s, const wchar_t* suffix) {
    size_t slen = std::wcslen(suffix);
    return s.size() >= slen && s.compare(s.size() - slen, slen, suffix) == 0;
}

void StartInitAsync() {
    if (!ReadyEvent) ReadyEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    InitThread = std::thread([]() {
        GUID emiGuid = { 0x45BD8344, 0x7ED6, 0x49CF, { 0xA4, 0x40, 0xC2, 0x76, 0xC9, 0x33, 0xB0, 0x53 } };
        ScopedDevInfoSet devInfo{ SetupDiGetClassDevsW(&emiGuid, nullptr, nullptr, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE) };
        if (devInfo.h != INVALID_HANDLE_VALUE) {
            std::vector<uint8_t> detBuf;
            SP_DEVICE_INTERFACE_DATA did{};
            did.cbSize = sizeof(SP_DEVICE_INTERFACE_DATA);
            for (DWORD idx = 0; SetupDiEnumDeviceInterfaces(devInfo.h, nullptr, &emiGuid, idx, &did); idx++) {
                DWORD req = 0;
                SetupDiGetDeviceInterfaceDetailW(devInfo.h, &did, nullptr, 0, &req, nullptr);
                if (req == 0) continue;
                if (detBuf.size() < req) detBuf.resize(req);
                std::memset(detBuf.data(), 0, req);
                auto det = reinterpret_cast<PSP_DEVICE_INTERFACE_DETAIL_DATA_W>(detBuf.data());
                det->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W);
                if (!SetupDiGetDeviceInterfaceDetailW(devInfo.h, &did, det, req, &req, nullptr)) continue;

                ScopedWinHandle hEmi{ CreateFileW(det->DevicePath, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr) };
                if (hEmi.h == INVALID_HANDLE_VALUE) continue;

                uint8_t vBuf[64]{};
                DWORD bRet = 0;
                if (!DeviceIoControl(hEmi.h, IOCTL_EMI_GET_VERSION, nullptr, 0, vBuf, sizeof(vBuf), &bRet, nullptr) || bRet < 2) continue;
                int16_t ver = 0;
                std::memcpy(&ver, vBuf, 2);
                if (ver != 2 || !DeviceIoControl(hEmi.h, IOCTL_EMI_GET_METADATA_SIZE, nullptr, 0, vBuf, sizeof(vBuf), &bRet, nullptr) || bRet < 4) continue;
                int32_t mSize = 0;
                std::memcpy(&mSize, vBuf, 4);
                if (mSize < 68) continue;

                std::vector<uint8_t> mBuf((size_t)mSize, 0);
                if (!DeviceIoControl(hEmi.h, IOCTL_EMI_GET_METADATA, nullptr, 0, mBuf.data(), (DWORD)mSize, &bRet, nullptr) || bRet < 68) continue;

                uint16_t chCount = 0;
                std::memcpy(&chCount, mBuf.data() + 66, 2);
                std::vector<int> pkgIndices;
                std::vector<int> pp1Indices;
                size_t off = 68;
                for (int i = 0; i < (int)chCount && off + 6 <= (size_t)bRet; i++) {
                    int32_t unit = 0;
                    uint16_t nSize = 0;
                    std::memcpy(&unit, mBuf.data() + off, 4);
                    std::memcpy(&nSize, mBuf.data() + off + 4, 2);
                    if (off + 6 + nSize <= (size_t)bRet && nSize >= 2 && unit == 0) {
                        size_t wcharLen = nSize / 2;
                        std::wstring chName(wcharLen, L'\0');
                        std::memcpy(&chName[0], mBuf.data() + off + 6, wcharLen * 2);
                        while (!chName.empty() && chName.back() == L'\0') chName.pop_back();
                        if (chName.rfind(L"RAPL_Package", 0) == 0) {
                            if (EndsWithW(chName, L"_PKG")) pkgIndices.push_back(i);
                            else if (EndsWithW(chName, L"_PP1")) pp1Indices.push_back(i);
                        }
                    }
                    off += 6 + nSize;
                }
                if (pkgIndices.empty() && pp1Indices.empty()) continue;

                std::vector<uint8_t> mData((size_t)chCount * 16, 0);
                DWORD measBytes = 0;
                if (!DeviceIoControl(hEmi.h, IOCTL_EMI_GET_MEASUREMENT, nullptr, 0, mData.data(), (DWORD)mData.size(), &measBytes, nullptr) || measBytes < (DWORD)mData.size()) {
                    continue;
                }

                std::lock_guard<std::mutex> lock(EmiMutex);
                DeviceHandle = hEmi.release();
                MeasBuffer = std::move(mData);
                PkgChannels.clear();
                Pp1Channels.clear();
                for (int ci : pkgIndices) {
                    ChannelState st{ ci, 0, 0 };
                    std::memcpy(&st.prevE, MeasBuffer.data() + ci * 16, 8);
                    std::memcpy(&st.prevT, MeasBuffer.data() + ci * 16 + 8, 8);
                    PkgChannels.push_back(st);
                }
                for (int ci : pp1Indices) {
                    ChannelState st{ ci, 0, 0 };
                    std::memcpy(&st.prevE, MeasBuffer.data() + ci * 16, 8);
                    std::memcpy(&st.prevT, MeasBuffer.data() + ci * 16 + 8, 8);
                    Pp1Channels.push_back(st);
                }
                IsReady.store(true);
                break;
            }
        }
        SetEvent(ReadyEvent);
    });
}

double ComputeChannelWatts(int ch, uint64_t& prevE, uint64_t& prevT) {
    if (ch < 0) return 0.0;
    uint64_t e = 0, t = 0;
    std::memcpy(&e, MeasBuffer.data() + ch * 16, 8);
    std::memcpy(&t, MeasBuffer.data() + ch * 16 + 8, 8);
    double watts = 0.0;
    if (t > prevT && e >= prevE) {
        watts = ((double)(e - prevE) * PICOWATT_HOURS_PER_100NS_TO_WATTS) / (double)(t - prevT);
    }
    prevE = e;
    prevT = t;
    return watts;
}

bool Sample(double& pkgWatts, double& igpuWatts) {
    pkgWatts = 0.0;
    igpuWatts = 0.0;
    std::lock_guard<std::mutex> lock(EmiMutex);
    if (!IsReady.load() || DeviceHandle == INVALID_HANDLE_VALUE || MeasBuffer.empty()) return false;
    DWORD bytesRet = 0;
    DWORD bufSz = (DWORD)MeasBuffer.size();
    if (!DeviceIoControl(DeviceHandle, IOCTL_EMI_GET_MEASUREMENT, nullptr, 0, MeasBuffer.data(), bufSz, &bytesRet, nullptr) || bytesRet < bufSz) {
        return false;
    }
    double pkgSum = 0.0;
    for (auto& ch : PkgChannels) pkgSum += ComputeChannelWatts(ch.idx, ch.prevE, ch.prevT);
    double pp1Sum = 0.0;
    for (auto& ch : Pp1Channels) pp1Sum += ComputeChannelWatts(ch.idx, ch.prevE, ch.prevT);
    pkgWatts = std::round(pkgSum * 10.0) / 10.0;
    igpuWatts = std::round(pp1Sum * 10.0) / 10.0;
    return true;
}

void Shutdown() {
    if (InitThread.joinable()) InitThread.join();
    std::lock_guard<std::mutex> lock(EmiMutex);
    IsReady.store(false);
    if (DeviceHandle != INVALID_HANDLE_VALUE) {
        CloseHandle(DeviceHandle);
        DeviceHandle = INVALID_HANDLE_VALUE;
    }
    PkgChannels.clear();
    Pp1Channels.clear();
    MeasBuffer.clear();
}

} // namespace EmiHost

// ============================================================================
// Direct Kernel D3DKMT Shared GPU Memory + EnumPageFilesW Host
// ============================================================================
namespace D3dKmtHost {

struct CT_LUID {
    uint32_t LowPart;
    int32_t HighPart;
};

struct CT_D3DKMT_ENUMADAPTERS2 {
    uint32_t NumAdapters;
    void* pAdapters;
};

struct CT_D3DKMT_ADAPTERINFO {
    uint32_t hAdapter;
    CT_LUID AdapterLuid;
    uint32_t NumOfSources;
    int32_t bPresentMoveRegionsPreferred;
};

struct CT_D3DKMT_CLOSEADAPTER {
    uint32_t hAdapter;
};

struct CT_QS_COUNTER { uint32_t Count; uint64_t Bytes; };
struct CT_QS_DMA_PKT { uint32_t a, b, c, d; };
struct CT_QS_QUEUE_PKT { uint32_t a, b; };
struct CT_QS_PKT_INFO { CT_QS_QUEUE_PKT QueuePacket[8]; CT_QS_DMA_PKT DmaPacket[4]; };
struct CT_QS_PREEMPT_INFO { uint32_t PreemptionCounter[16]; };
struct CT_QS_PROC_NODE_INFO {
    int64_t RunningTime;
    uint32_t ContextSwitch;
    CT_QS_PREEMPT_INFO PreemptionStatistics;
    CT_QS_PKT_INFO PacketStatistics;
    uint64_t Reserved[8];
};
struct CT_QS_NODE_INFO {
    CT_QS_PROC_NODE_INFO GlobalInformation;
    CT_QS_PROC_NODE_INFO SystemInformation;
    uint64_t Reserved[8];
};
struct CT_QS_MEM { uint64_t TotalBytesEvicted; uint32_t AllocsCommitted; uint32_t AllocsResident; };
struct CT_QS_SEG_INFO {
    uint64_t CommitLimit;
    uint64_t BytesCommitted;
    uint64_t BytesResident;
    CT_QS_MEM Memory;
    uint32_t Aperture;
    uint64_t TotalBytesEvictedByPriority[5];
    uint64_t SystemMemoryEndAddress;
    uint64_t PowerFlags;
    uint64_t Reserved[6];
};
struct CT_QS_REF_DMA { uint32_t f[14]; };
struct CT_QS_RENAMING { uint32_t f[9]; };
struct CT_QS_PREP { uint32_t f[4]; CT_QS_COUNTER AllocationsTrimmed; };
struct CT_QS_PAGING_FAULT { CT_QS_COUNTER c1[10]; uint32_t f0, f1; CT_QS_COUNTER c2[6]; };
struct CT_QS_PAGING_TRANSFER { uint64_t f[8]; };
struct CT_QS_SWIZZLING { uint32_t a, b; };
struct CT_QS_LOCKS { uint32_t f[7]; };
struct CT_QS_ALLOC { CT_QS_COUNTER c[7]; };
struct CT_QS_TERM { CT_QS_COUNTER c[4]; };
struct CT_QS_ADAPTER_INFO {
    uint32_t NbSegments, NodeCount, VidPnSourceCount, VSyncEnabled, TdrDetectedCount;
    int64_t ZeroLengthDmaBuffers;
    uint64_t RestartedPeriod;
    CT_QS_REF_DMA ReferenceDmaBuffer;
    CT_QS_RENAMING Renaming;
    CT_QS_PREP Preparation;
    CT_QS_PAGING_FAULT PagingFault;
    CT_QS_PAGING_TRANSFER PagingTransfer;
    CT_QS_SWIZZLING SwizzlingRange;
    CT_QS_LOCKS Locks;
    CT_QS_ALLOC Allocations;
    CT_QS_TERM Terminations;
    uint64_t Reserved[8];
};

using EnumAdapters2Fn = int (WINAPI*)(CT_D3DKMT_ENUMADAPTERS2*);
using CloseAdapterFn = int (WINAPI*)(CT_D3DKMT_CLOSEADAPTER*);
using QueryStatsFn = int (WINAPI*)(void*);

struct AdapterEntry {
    CT_LUID Luid;
    std::vector<uint32_t> ApertureSegments;
};

std::mutex D3dMutex;
EnumAdapters2Fn pEnumAdapters2 = nullptr;
CloseAdapterFn pCloseAdapter = nullptr;
QueryStatsFn pQueryStatistics = nullptr;
bool HasCachedAdapters = false;
std::vector<AdapterEntry> CachedAdapters;
std::vector<uint8_t> QueryBuf;
int HdrSize = 0;
int ResultSize = 0;
double PageSizeBytes = 4096.0;

bool QuerySegmentInfo(const CT_LUID& luid, uint32_t segId, CT_QS_SEG_INFO& outSeg) {
    std::memset(QueryBuf.data(), 0, QueryBuf.size());
    int32_t qSeg = 3;
    int32_t sId = (int32_t)segId;
    std::memcpy(QueryBuf.data() + 0, &qSeg, 4);
    std::memcpy(QueryBuf.data() + 4, &luid.LowPart, 4);
    std::memcpy(QueryBuf.data() + 8, &luid.HighPart, 4);
    std::memcpy(QueryBuf.data() + HdrSize + ResultSize, &sId, 4);
    if (pQueryStatistics(QueryBuf.data()) != 0) return false;
    std::memcpy(&outSeg, QueryBuf.data() + HdrSize, sizeof(CT_QS_SEG_INFO));
    return true;
}

void Init() {
    std::lock_guard<std::mutex> lock(D3dMutex);
    PERFORMANCE_INFORMATION pi{};
    pi.cb = sizeof(PERFORMANCE_INFORMATION);
    if (GetPerformanceInfo(&pi, pi.cb) && pi.PageSize > 0) {
        PageSizeBytes = (double)pi.PageSize;
    }
    if (HasCachedAdapters) return;
    HasCachedAdapters = true;

    HMODULE hGdi = GetModuleHandleW(L"gdi32.dll");
    if (!hGdi) return;
    pEnumAdapters2 = (EnumAdapters2Fn)GetProcAddress(hGdi, "D3DKMTEnumAdapters2");
    pCloseAdapter = (CloseAdapterFn)GetProcAddress(hGdi, "D3DKMTCloseAdapter");
    pQueryStatistics = (QueryStatsFn)GetProcAddress(hGdi, "D3DKMTQueryStatistics");
    if (!pEnumAdapters2 || !pCloseAdapter || !pQueryStatistics) return;

    int szAd = (int)sizeof(CT_QS_ADAPTER_INFO);
    int szNode = (int)sizeof(CT_QS_NODE_INFO);
    int szSeg = (int)sizeof(CT_QS_SEG_INFO);
    ResultSize = std::max(szAd, std::max(szNode, szSeg));
    HdrSize = (sizeof(void*) == 8) ? 24 : 16;
    QueryBuf.assign((size_t)(HdrSize + ResultSize + 64), 0);

    CT_D3DKMT_ENUMADAPTERS2 ea{};
    if (pEnumAdapters2(&ea) == 0 && ea.NumAdapters > 0) {
        std::vector<CT_D3DKMT_ADAPTERINFO> ads(ea.NumAdapters);
        ea.pAdapters = ads.data();
        if (pEnumAdapters2(&ea) == 0) {
            std::unordered_set<int64_t> seen;
            for (uint32_t i = 0; i < ea.NumAdapters; i++) {
                const auto& info = ads[i];
                int64_t lk = ((int64_t)info.AdapterLuid.HighPart << 32) | info.AdapterLuid.LowPart;
                if (seen.insert(lk).second) {
                    std::memset(QueryBuf.data(), 0, QueryBuf.size());
                    int32_t qType = 0;
                    std::memcpy(QueryBuf.data() + 0, &qType, 4);
                    std::memcpy(QueryBuf.data() + 4, &info.AdapterLuid.LowPart, 4);
                    std::memcpy(QueryBuf.data() + 8, &info.AdapterLuid.HighPart, 4);
                    if (pQueryStatistics(QueryBuf.data()) == 0) {
                        uint32_t nbSegs = 0;
                        std::memcpy(&nbSegs, QueryBuf.data() + HdrSize, 4);
                        AdapterEntry entry;
                        entry.Luid = info.AdapterLuid;
                        for (uint32_t s = 0; s < nbSegs; s++) {
                            CT_QS_SEG_INFO segInfo{};
                            if (QuerySegmentInfo(info.AdapterLuid, s, segInfo) && segInfo.Aperture == 1) {
                                entry.ApertureSegments.push_back(s);
                            }
                        }
                        if (!entry.ApertureSegments.empty()) {
                            CachedAdapters.push_back(std::move(entry));
                        }
                    }
                }
                CT_D3DKMT_CLOSEADAPTER cl{ info.hAdapter };
                pCloseAdapter(&cl);
            }
        }
    }
}

double SampleMaxSharedMB() {
    std::lock_guard<std::mutex> lock(D3dMutex);
    if (!HasCachedAdapters || !pQueryStatistics || QueryBuf.empty()) return 0.0;
    double maxMb = 0.0;
    for (const auto& ad : CachedAdapters) {
        uint64_t sharedBytes = 0;
        for (uint32_t segId : ad.ApertureSegments) {
            CT_QS_SEG_INFO segInfo{};
            if (QuerySegmentInfo(ad.Luid, segId, segInfo)) {
                sharedBytes += segInfo.BytesResident;
            }
        }
        double mb = std::round((double)sharedBytes / (1024.0 * 1024.0));
        if (mb > maxMb) maxMb = mb;
    }
    return maxMb;
}

struct PageFileAccum {
    uint64_t totalPages = 0;
    uint64_t usedPages = 0;
};

BOOL CALLBACK EnumPageFileCb(LPVOID pContext, PENUM_PAGE_FILE_INFORMATION pInfo, LPCWSTR) {
    auto* acc = reinterpret_cast<PageFileAccum*>(pContext);
    acc->totalPages += (uint64_t)pInfo->TotalSize;
    acc->usedPages += (uint64_t)pInfo->TotalInUse;
    return TRUE;
}

void SamplePageFile(double& usedGB, double& totalGB, double& pct) {
    usedGB = 0.0;
    totalGB = 0.0;
    pct = 0.0;
    PageFileAccum acc{};
    EnumPageFilesW(EnumPageFileCb, &acc);
    if (acc.totalPages > 0) {
        totalGB = std::round((((double)acc.totalPages * PageSizeBytes) / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0;
        usedGB = std::round((((double)acc.usedPages * PageSizeBytes) / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0;
        pct = std::round(((double)acc.usedPages * 100.0) / (double)acc.totalPages);
    }
}

void Shutdown() {
    std::lock_guard<std::mutex> lock(D3dMutex);
    CachedAdapters.clear();
    QueryBuf.clear();
}

} // namespace D3dKmtHost

// ============================================================================
// PDH Fallback RAPL Host
// ============================================================================
namespace PdhHost {

std::mutex PdhMutex;
std::atomic<bool> IsInitialized{false};
PDH_HQUERY Query = nullptr;
std::vector<PDH_HCOUNTER> PkgCounters;
std::vector<PDH_HCOUNTER> Pp1Counters;

void EnsureFallbackRaplInit() {
    if (IsInitialized.load()) return;
    std::lock_guard<std::mutex> lock(PdhMutex);
    if (IsInitialized.load()) return;
    PDH_HQUERY q = nullptr;
    if (PdhOpenQueryW(nullptr, 0, &q) == ERROR_SUCCESS) {
        std::vector<PDH_HCOUNTER> pkgList;
        std::vector<PDH_HCOUNTER> pp1List;
        DWORD bufLen = 0;
        const wchar_t* pattern = L"\\Energy Meter(*)\\Power";
        PdhExpandWildCardPathW(nullptr, pattern, nullptr, &bufLen, 0);
        if (bufLen > 0) {
            std::vector<wchar_t> paths(bufLen, L'\0');
            if (PdhExpandWildCardPathW(nullptr, pattern, paths.data(), &bufLen, 0) == ERROR_SUCCESS) {
                const wchar_t* p = paths.data();
                while (*p) {
                    std::wstring inst(p);
                    p += inst.size() + 1;
                    size_t lParen = inst.find(L'(');
                    size_t rParen = inst.rfind(L')');
                    if (lParen != std::wstring::npos && rParen != std::wstring::npos && rParen > lParen + 1) {
                        std::wstring name = inst.substr(lParen + 1, rParen - lParen - 1);
                        if (name.rfind(L"RAPL_Package", 0) == 0) {
                            bool isPkg = name.size() >= 4 && name.compare(name.size() - 4, 4, L"_PKG") == 0;
                            bool isPp1 = name.size() >= 4 && name.compare(name.size() - 4, 4, L"_PP1") == 0;
                            if (isPkg || isPp1) {
                                PDH_HCOUNTER h = nullptr;
                                if (PdhAddEnglishCounterW(q, inst.c_str(), 0, &h) == ERROR_SUCCESS && h) {
                                    if (isPkg) pkgList.push_back(h);
                                    else pp1List.push_back(h);
                                }
                            }
                        }
                    }
                }
            }
        }
        if (!pkgList.empty() || !pp1List.empty()) {
            PdhCollectQueryData(q);
            Query = q;
            PkgCounters = std::move(pkgList);
            Pp1Counters = std::move(pp1List);
            IsInitialized.store(true);
            return;
        }
        PdhCloseQuery(q);
    }
}

void SampleRaplFallback(double& pkgWatts, double& igpuWatts) {
    pkgWatts = 0.0;
    igpuWatts = 0.0;
    std::lock_guard<std::mutex> lock(PdhMutex);
    if (!IsInitialized.load() || !Query) return;
    PdhCollectQueryData(Query);
    double pkgSum = 0.0;
    for (PDH_HCOUNTER h : PkgCounters) {
        PDH_FMT_COUNTERVALUE v{};
        if (PdhGetFormattedCounterValue(h, PDH_FMT_DOUBLE, nullptr, &v) == ERROR_SUCCESS && v.CStatus == 0 && v.doubleValue > 0.0) {
            pkgSum += v.doubleValue / 1000.0;
        }
    }
    double pp1Sum = 0.0;
    for (PDH_HCOUNTER h : Pp1Counters) {
        PDH_FMT_COUNTERVALUE v{};
        if (PdhGetFormattedCounterValue(h, PDH_FMT_DOUBLE, nullptr, &v) == ERROR_SUCCESS && v.CStatus == 0 && v.doubleValue > 0.0) {
            pp1Sum += v.doubleValue / 1000.0;
        }
    }
    pkgWatts = std::round(pkgSum * 10.0) / 10.0;
    igpuWatts = std::round(pp1Sum * 10.0) / 10.0;
}

void Shutdown() {
    std::lock_guard<std::mutex> lock(PdhMutex);
    IsInitialized.store(false);
    PkgCounters.clear();
    Pp1Counters.clear();
    if (Query) {
        PdhCloseQuery(Query);
        Query = nullptr;
    }
}

} // namespace PdhHost

// ============================================================================
// Display Control, DDC/CI Empirical Probing & Telemetry Serialization
// ============================================================================
namespace MonitorController {

struct DisplayDeviceItem {
    std::string id;
    std::string pnpId;
    std::string gdiDevice;
    std::string name;
    int left = 0;
    int top = 0;
    int width = 0;
    int height = 0;
    bool isPrimary = false;
    bool isInternal = false;
    int brightness = -1;
    int contrast = -1;
    int gainR = -1;
    int gainG = -1;
    int gainB = -1;
    int inputSource = -1;
    int colorPreset = -1;
    int overdrive = -1;
    int strobing = -1;
    int freeSync = -1;
    int dcr = -1;
    int vcpMask = -1;
    std::vector<int> colorPresets;
    std::vector<int> inputSources;
};

struct BoundPhysicalMonitor {
    std::string id;
    HANDLE hPhys = nullptr;
    std::shared_ptr<std::vector<PHYSICAL_MONITOR>> monitorSet;
    std::string gdiDevice;
    std::string pnpId;
    std::string name;
    int left = 0;
    int top = 0;
    int width = 0;
    int height = 0;
    bool isPrimary = false;
    bool isInternal = false;
    int initialBrightness = -1;
    std::vector<int> supportedColorPresets;
    std::vector<int> supportedInputSources;
};

struct TelemetryUpdateItem {
    std::string id;
    bool isInternal = false;
    uint8_t curLcd = 50;
    int brightVal = -1;
    int contrastVal = -1;
    int rGain = -1, gGain = -1, bGain = -1;
    int preset = -1;
    int input = -1, strobing = -1, od = -1, fs = -1, dcr = -1;
    int vcpMask = -1;
    bool hasColorPresets = false;
    bool hasInputSources = false;
    bool needCapDiscovery = false;
    std::string capCacheKey;
    std::vector<int> colorPresets;
    std::vector<int> inputSources;
    std::string friendlyName;
};

constexpr int VCP_MASK_COLOR_PRESET = 1 << 0;
constexpr int VCP_MASK_RGB_GAINS = 1 << 1;
constexpr int VCP_MASK_INPUT_SOURCE = 1 << 2;
constexpr int VCP_MASK_FREESYNC = 1 << 3;
constexpr int VCP_MASK_VRB_E5 = 1 << 4;
constexpr int VCP_MASK_VRB_EF = 1 << 5;
constexpr int VCP_MASK_OVERDRIVE = 1 << 6;
constexpr int VCP_MASK_DCR = 1 << 7;

std::atomic<bool> IsRunning{true};
std::atomic<bool> HasProbed{false};
std::atomic<bool> IsProbing{false};
std::atomic<bool> ProbePending{false};
std::atomic<bool> ForceRebindPending{false};
std::atomic<bool> ForceFullVcpDiscovery{false};
std::atomic<int> PendingProbeId{0};
std::atomic<int> CompletedProbeId{0};
HANDLE WakeSignal = nullptr;
HANDLE ProbeReadyEvent = nullptr;

struct PendingControlWrite {
    std::string monitorId;
    std::string pnpId;
    std::string gdiDevice;
    std::string control;
    int value = 0;
    bool isInternal = false;
};

std::vector<DisplayDeviceItem> CurrentMonitors;
std::vector<BoundPhysicalMonitor> BoundMonitors;
std::unordered_map<std::string, std::string> SavedFriendlyNames;
std::unordered_map<std::string, int> SavedVcpMasks;
std::unordered_map<std::string, std::vector<int>> SavedColorPresets;
std::unordered_map<std::string, std::vector<int>> SavedInputSources;
std::unordered_set<std::string> AttemptedCapKeys;
std::vector<std::string> PendingCapKeys;
std::unordered_map<std::string, std::string> EdidNameCache;
std::string SavedInternalPnpId;
std::mutex SyncMutex;
std::mutex ProbeMutex;
std::mutex CapThreadMutex;
std::mutex ControlQueueMutex;
std::condition_variable ControlQueueCv;
std::deque<std::string> ControlQueueOrder;
std::unordered_map<std::string, PendingControlWrite> ControlQueueMap;
std::atomic<bool> ControlWorkerBusy{false};
std::atomic<bool> InitDisplayReceived{false};
std::atomic<bool> IsCapDiscovering{false};
std::thread ProbeThread;
std::thread StdinThread;
std::thread ControlThread;
std::thread CapThread;

int internalContrast = 50;
int internalGainR = 50;
int internalGainG = 50;
int internalGainB = 50;

void DestroyPhysicalMonitorVec(std::vector<PHYSICAL_MONITOR>* p) {
    if (!p) return;
    if (!p->empty()) {
        DestroyPhysicalMonitors((DWORD)p->size(), p->data());
    }
    delete p;
}

void ReleaseBoundMonitorsLocked() {
    // Physical monitor handles are owned by shared_ptr custom deleters so in-flight
    // probe/control snapshots keep their handles valid until released.
    BoundMonitors.clear();
}

std::string ExtractPnpIdFromDeviceString(const std::string& devId) {
    if (devId.empty()) return std::string();
    size_t p1 = devId.find('\\');
    if (p1 != std::string::npos && devId.rfind("\\\\?\\", 0) != 0) {
        size_t p2 = devId.find('\\', p1 + 1);
        if (p2 != std::string::npos) return devId.substr(p1 + 1, p2 - p1 - 1);
        return devId.substr(p1 + 1);
    }
    size_t h1 = devId.find('#');
    if (h1 != std::string::npos) {
        size_t h2 = devId.find('#', h1 + 1);
        if (h2 != std::string::npos) return devId.substr(h1 + 1, h2 - h1 - 1);
        return devId.substr(h1 + 1);
    }
    return devId;
}

bool IsInternalOutputTechnology(DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY tech) {
    return tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL ||
           tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED ||
           tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS ||
           tech == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED;
}

bool QueryActiveInternalDisplays(
    std::unordered_set<std::string>& outInternalGdiLower,
    std::unordered_set<std::string>& outInternalPnpLower,
    std::string& outFirstInternalGdi)
{
    outInternalGdiLower.clear();
    outInternalPnpLower.clear();
    outFirstInternalGdi.clear();

    for (int attempt = 0; attempt < 2; attempt++) {
        UINT32 pathCount = 0;
        UINT32 modeCount = 0;
        if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &pathCount, &modeCount) != ERROR_SUCCESS) {
            return false;
        }
        std::vector<DISPLAYCONFIG_PATH_INFO> paths(pathCount);
        std::vector<DISPLAYCONFIG_MODE_INFO> modes(modeCount);
        LONG rc = QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &pathCount, paths.data(), &modeCount, modes.data(), nullptr);
        if (rc == ERROR_INSUFFICIENT_BUFFER) {
            continue;
        }
        if (rc != ERROR_SUCCESS) {
            return false;
        }
        paths.resize(pathCount);
        for (const auto& path : paths) {
            if (!IsInternalOutputTechnology(path.targetInfo.outputTechnology)) continue;

            DISPLAYCONFIG_SOURCE_DEVICE_NAME srcName{};
            srcName.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            srcName.header.size = sizeof(srcName);
            srcName.header.adapterId = path.sourceInfo.adapterId;
            srcName.header.id = path.sourceInfo.id;
            if (DisplayConfigGetDeviceInfo(&srcName.header) == ERROR_SUCCESS && srcName.viewGdiDeviceName[0] != L'\0') {
                std::string gdi = WideToUtf8(srcName.viewGdiDeviceName);
                if (outFirstInternalGdi.empty()) outFirstInternalGdi = gdi;
                outInternalGdiLower.insert(ToLowerAscii(gdi));
            }

            DISPLAYCONFIG_TARGET_DEVICE_NAME tgtName{};
            tgtName.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
            tgtName.header.size = sizeof(tgtName);
            tgtName.header.adapterId = path.targetInfo.adapterId;
            tgtName.header.id = path.targetInfo.id;
            if (DisplayConfigGetDeviceInfo(&tgtName.header) == ERROR_SUCCESS && tgtName.monitorDevicePath[0] != L'\0') {
                std::string pnp = ExtractPnpIdFromDeviceString(WideToUtf8(tgtName.monitorDevicePath));
                if (!pnp.empty()) {
                    outInternalPnpLower.insert(ToLowerAscii(pnp));
                }
            }
        }
        return true;
    }
    return false;
}

std::string GetMonitorGeometryAndPnpId(
    HMONITOR hMonitor,
    std::string& gdiDevName,
    int& left,
    int& top,
    int& width,
    int& height,
    bool& isPrimary)
{
    gdiDevName.clear();
    left = 0;
    top = 0;
    width = 0;
    height = 0;
    isPrimary = false;
    MONITORINFOEXW mi{};
    mi.cbSize = sizeof(MONITORINFOEXW);
    if (GetMonitorInfoW(hMonitor, &mi)) {
        gdiDevName = WideToUtf8(mi.szDevice);
        left = mi.rcMonitor.left;
        top = mi.rcMonitor.top;
        width = mi.rcMonitor.right - mi.rcMonitor.left;
        height = mi.rcMonitor.bottom - mi.rcMonitor.top;
        isPrimary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0;
        DISPLAY_DEVICEW dd{};
        dd.cb = sizeof(DISPLAY_DEVICEW);
        if (EnumDisplayDevicesW(mi.szDevice, 0, &dd, 0) && dd.DeviceID[0] != L'\0') {
            return ExtractPnpIdFromDeviceString(WideToUtf8(dd.DeviceID));
        }
    }
    return std::string();
}

std::string GetMonitorFriendlyNameFromEdid(const std::string& pnpId) {
    if (pnpId.empty()) return std::string();
    std::string lowerKey = ToLowerAscii(pnpId);
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        auto it = EdidNameCache.find(lowerKey);
        if (it != EdidNameCache.end()) return it->second;
    }

    std::wstring subKey = L"SYSTEM\\CurrentControlSet\\Enum\\DISPLAY\\" + Utf8ToWide(pnpId);
    ScopedRegKey hDisplay;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, subKey.c_str(), 0, KEY_READ, &hDisplay.h) == ERROR_SUCCESS) {
        WCHAR subName[256];
        for (DWORD idx = 0;; idx++) {
            DWORD len = 256;
            if (RegEnumKeyExW(hDisplay.h, idx, subName, &len, nullptr, nullptr, nullptr, nullptr) != ERROR_SUCCESS) break;
            std::wstring devParamPath = std::wstring(subName) + L"\\Device Parameters";
            ScopedRegKey hParam;
            if (RegOpenKeyExW(hDisplay.h, devParamPath.c_str(), 0, KEY_READ, &hParam.h) == ERROR_SUCCESS) {
                BYTE edid[512]{};
                DWORD edidLen = sizeof(edid);
                DWORD type = 0;
                if (RegQueryValueExW(hParam.h, L"EDID", nullptr, &type, edid, &edidLen) == ERROR_SUCCESS && edidLen >= 128) {
                    for (DWORD off = 54; off <= 108; off += 18) {
                        if (off + 18 <= edidLen && edid[off] == 0 && edid[off + 1] == 0 && edid[off + 2] == 0 && edid[off + 3] == 0xFC) {
                            std::string name;
                            for (DWORD k = 0; k < 13; k++) {
                                char c = (char)edid[off + 5 + k];
                                if (c == '\n' || c == '\r' || c == '\0') break;
                                name.push_back(c);
                            }
                            TrimAscii(name);
                            if (!name.empty()) {
                                std::lock_guard<std::mutex> lock(SyncMutex);
                                EdidNameCache[lowerKey] = name;
                                return name;
                            }
                        }
                    }
                }
            }
        }
    }
    return std::string();
}

#pragma pack(push, 1)
struct DISPLAY_BRIGHTNESS {
    uint8_t ucDisplayPolicy;
    uint8_t ucACBrightness;
    uint8_t ucDCBrightness;
};
#pragma pack(pop)

DWORD SetLcdBrightnessKernel(uint8_t level) {
    ScopedWinHandle hLcd{ CreateFileW(L"\\\\.\\LCD", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr) };
    if (hLcd.h == INVALID_HANDLE_VALUE) {
        hLcd.reset(CreateFileW(L"\\\\.\\LCD", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr));
        if (hLcd.h == INVALID_HANDLE_VALUE) return GetLastError();
    }
    DISPLAY_BRIGHTNESS db{ 3, level, level };
    DWORD retBytes = 0;
    BOOL ok = DeviceIoControl(hLcd.h, 0x23049Cu, &db, sizeof(db), nullptr, 0, &retBytes, nullptr);
    if (!ok) {
        db.ucDisplayPolicy = 1;
        ok = DeviceIoControl(hLcd.h, 0x23049Cu, &db, sizeof(db), nullptr, 0, &retBytes, nullptr);
    }
    return ok ? 0 : GetLastError();
}

DWORD QueryLcdBrightness(uint8_t& level) {
    level = 50;
    ScopedWinHandle hLcd{ CreateFileW(L"\\\\.\\LCD", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr) };
    if (hLcd.h == INVALID_HANDLE_VALUE) {
        hLcd.reset(CreateFileW(L"\\\\.\\LCD", 0, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr));
        if (hLcd.h == INVALID_HANDLE_VALUE) return GetLastError();
    }
    DISPLAY_BRIGHTNESS db{};
    DWORD retBytes = 0;
    BOOL ok = DeviceIoControl(hLcd.h, 0x230498u, nullptr, 0, &db, sizeof(db), &retBytes, nullptr);
    if (ok) {
        level = (db.ucDisplayPolicy == 2) ? db.ucDCBrightness : db.ucACBrightness;
    }
    return ok ? 0 : GetLastError();
}

bool ApplyInternalCalibrationRamp(const std::string& gdiDeviceName, int contrastVal, int rGain, int gGain, int bGain, int softwareBrightVal = 100) {
    if (gdiDeviceName.empty()) return false;
    std::wstring devW = Utf8ToWide(gdiDeviceName);
    HDC hdc = CreateDCW(L"DISPLAY", devW.c_str(), nullptr, nullptr);
    if (!hdc) hdc = CreateDCW(devW.c_str(), nullptr, nullptr, nullptr);
    if (!hdc) return false;

    uint16_t ramp[3 * 256]{};
    double bScale = std::max(0.10, std::min(1.0, softwareBrightVal / 100.0));
    double cMult = std::max(0.1, std::min(2.0, contrastVal / 50.0));
    double chScale[3] = {
        std::max(0.2, std::min(2.0, rGain / 50.0)),
        std::max(0.2, std::min(2.0, gGain / 50.0)),
        std::max(0.2, std::min(2.0, bGain / 50.0))
    };
    for (int c = 0; c < 3; c++) {
        for (int i = 0; i < 256; i++) {
            double norm = i / 255.0;
            double adjusted = ((norm - 0.5) * cMult + 0.5) * chScale[c] * bScale;
            if (adjusted < 0.0) adjusted = 0.0;
            if (adjusted > 1.0) adjusted = 1.0;
            ramp[c * 256 + i] = (uint16_t)(adjusted * 65535.0);
        }
    }
    BOOL ok = SetDeviceGammaRamp(hdc, ramp);
    DeleteDC(hdc);
    return ok != FALSE;
}

void SetInternalDisplayCalibration(int contrast, int r, int g, int b) {
    std::string targetGdi;
    bool hasBoundInternal = false;
    int cVal = 50, rVal = 50, gVal = 50, bVal = 50;
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        if (contrast >= 0) internalContrast = ClampPercent(contrast);
        if (r >= 0) internalGainR = ClampPercent(r);
        if (g >= 0) internalGainG = ClampPercent(g);
        if (b >= 0) internalGainB = ClampPercent(b);
        cVal = internalContrast;
        rVal = internalGainR;
        gVal = internalGainG;
        bVal = internalGainB;
        for (auto& m : CurrentMonitors) {
            if (m.isInternal) {
                m.contrast = cVal;
                m.gainR = rVal;
                m.gainG = gVal;
                m.gainB = bVal;
                targetGdi = m.gdiDevice;
                hasBoundInternal = true;
            }
        }
    }
    if (!hasBoundInternal) {
        std::unordered_set<std::string> internalGdiSet;
        std::unordered_set<std::string> internalPnpSet;
        std::string firstInternalGdi;
        if (QueryActiveInternalDisplays(internalGdiSet, internalPnpSet, firstInternalGdi)) {
            if (firstInternalGdi.empty()) {
                return;
            }
            targetGdi = firstInternalGdi;
        }
    }
    if (targetGdi.empty()) return;
    ApplyInternalCalibrationRamp(targetGdi, cVal, rVal, gVal, bVal, 100);
}

bool InvokeWmiSetBrightness(uint8_t val) {
    HRESULT hrCo = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool didCoInit = (hrCo == S_OK || hrCo == S_FALSE);
    bool result = false;

    IWbemLocator* pLoc = nullptr;
    IWbemServices* pSvc = nullptr;
    IEnumWbemClassObject* pEnum = nullptr;
    IWbemClassObject* pClass = nullptr;
    IWbemClassObject* pInSig = nullptr;

    BSTR ns = SysAllocString(L"ROOT\\WMI");
    BSTR cls = SysAllocString(L"WmiMonitorBrightnessMethods");
    BSTR mth = SysAllocString(L"WmiSetBrightness");
    BSTR wql = SysAllocString(L"WQL");
    BSTR qry = SysAllocString(L"SELECT __PATH FROM WmiMonitorBrightnessMethods");

    if (SUCCEEDED(CoCreateInstance(CLSID_WbemLocator, nullptr, CLSCTX_INPROC_SERVER, IID_IWbemLocator, (void**)&pLoc)) && pLoc) {
        if (SUCCEEDED(pLoc->ConnectServer(ns, nullptr, nullptr, nullptr, 0, nullptr, nullptr, &pSvc)) && pSvc) {
            CoSetProxyBlanket(pSvc, RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, nullptr, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, nullptr, EOAC_NONE);
            if (SUCCEEDED(pSvc->GetObject(cls, 0, nullptr, &pClass, nullptr)) && pClass) {
                if (SUCCEEDED(pClass->GetMethod(mth, 0, &pInSig, nullptr)) && pInSig) {
                    if (SUCCEEDED(pSvc->ExecQuery(wql, qry, WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY, nullptr, &pEnum)) && pEnum) {
                        IWbemClassObject* pObj = nullptr;
                        ULONG uRet = 0;
                        if (pEnum->Next(WBEM_INFINITE, 1, &pObj, &uRet) == S_OK && pObj) {
                            VARIANT vPath{};
                            VariantInit(&vPath);
                            if (SUCCEEDED(pObj->Get(L"__PATH", 0, &vPath, nullptr, nullptr)) && vPath.vt == VT_BSTR) {
                                IWbemClassObject* pInParams = nullptr;
                                if (SUCCEEDED(pInSig->SpawnInstance(0, &pInParams)) && pInParams) {
                                    VARIANT vTimeout{};
                                    VariantInit(&vTimeout);
                                    vTimeout.vt = VT_I4;
                                    vTimeout.lVal = 1;
                                    pInParams->Put(L"Timeout", 0, &vTimeout, 0);
                                    VariantClear(&vTimeout);

                                    VARIANT vBright{};
                                    VariantInit(&vBright);
                                    vBright.vt = VT_UI1;
                                    vBright.bVal = val;
                                    pInParams->Put(L"Brightness", 0, &vBright, 0);
                                    VariantClear(&vBright);

                                    if (SUCCEEDED(pSvc->ExecMethod(vPath.bstrVal, mth, 0, nullptr, pInParams, nullptr, nullptr))) {
                                        result = true;
                                    }
                                    pInParams->Release();
                                }
                            }
                            VariantClear(&vPath);
                            pObj->Release();
                        }
                    }
                }
            }
        }
    }

    SysFreeString(ns);
    SysFreeString(cls);
    SysFreeString(mth);
    SysFreeString(wql);
    SysFreeString(qry);
    if (pEnum) pEnum->Release();
    if (pInSig) pInSig->Release();
    if (pClass) pClass->Release();
    if (pSvc) pSvc->Release();
    if (pLoc) pLoc->Release();
    if (didCoInit) CoUninitialize();
    return result;
}

std::vector<int> ParseVcpSupportedValues(const std::string& cap, const std::string& targetCode) {
    std::vector<int> result;
    const std::string wantCode = ToLowerAscii(targetCode);
    int depth = 0;
    size_t i = 0;
    size_t n = cap.size();
    while (i < n) {
        char c = cap[i];
        if (c == '(') { depth++; i++; continue; }
        if (c == ')') { depth = std::max(0, depth - 1); i++; continue; }
        if (depth == 1 && (c == 'v' || c == 'V') && i + 4 <= n && ToLowerAscii(cap.substr(i, 4)) == "vcp(") {
            i += 4;
            int vcpBaseDepth = depth + 1;
            depth = vcpBaseDepth;
            while (i < n && depth >= vcpBaseDepth) {
                if (cap[i] == '(') { depth++; i++; continue; }
                if (cap[i] == ')') { depth--; i++; continue; }
                if (depth == vcpBaseDepth && std::isxdigit((unsigned char)cap[i])) {
                    size_t tokStart = i;
                    while (i < n && std::isxdigit((unsigned char)cap[i])) i++;
                    std::string codeTok = cap.substr(tokStart, i - tokStart);
                    while (i < n && cap[i] == ' ') i++;
                    if (i < n && cap[i] == '(') {
                        i++;
                        int listDepth = vcpBaseDepth + 1;
                        depth = listDepth;
                        bool isMatch = (ToLowerAscii(codeTok) == wantCode);
                        while (i < n && depth >= listDepth) {
                            if (cap[i] == '(') { depth++; i++; continue; }
                            if (cap[i] == ')') { depth--; i++; continue; }
                            if (isMatch && depth == listDepth && std::isxdigit((unsigned char)cap[i])) {
                                size_t vStart = i;
                                while (i < n && std::isxdigit((unsigned char)cap[i])) i++;
                                int v = (int)std::strtol(cap.substr(vStart, i - vStart).c_str(), nullptr, 16);
                                if (std::find(result.begin(), result.end(), v) == result.end()) {
                                    result.push_back(v);
                                }
                            } else {
                                i++;
                            }
                        }
                    }
                    continue;
                }
                i++;
            }
            break;
        }
        i++;
    }
    return result;
}

std::string ByteToHex2(uint8_t b) {
    static const char hex[] = "0123456789ABCDEF";
    std::string out(2, '0');
    out[0] = hex[(b >> 4) & 0x0F];
    out[1] = hex[b & 0x0F];
    return out;
}

void ReadMonitorCapabilities(HANDLE hPhys, std::vector<int>& outPresets, std::vector<int>& outInputs) {
    outPresets.clear();
    outInputs.clear();
    DWORD capLen = 0;
    if (!GetCapabilitiesStringLength(hPhys, &capLen) || capLen == 0) return;
    std::string cap((size_t)capLen, '\0');
    if (!CapabilitiesRequestAndCapabilitiesReply(hPhys, &cap[0], capLen)) return;
    size_t nulPos = cap.find('\0');
    if (nulPos != std::string::npos) cap.resize(nulPos);
    outPresets = ParseVcpSupportedValues(cap, ByteToHex2(ProfileConfig::Monitor.vcpColorPreset));
    outInputs = ParseVcpSupportedValues(cap, ByteToHex2(ProfileConfig::Monitor.vcpInputSource));
}

void RequestEmpiricalProbe(int probeId = 0, bool forceRebind = false);
void RequestAsyncCapDiscovery(const std::vector<std::string>& cacheKeys);

void BindPhysicalMonitors(bool signalWake = false) {
    struct RawEnumEntry {
        HMONITOR hMonitor;
        std::string gdiDev;
        std::string pnpId;
        int left;
        int top;
        int width;
        int height;
        bool isPrimary;
    };
    std::vector<RawEnumEntry> enumItems;

    auto enumProc = [](HMONITOR hMonitor, HDC, LPRECT, LPARAM data) -> BOOL {
        auto* items = reinterpret_cast<std::vector<RawEnumEntry>*>(data);
        std::string gdiDev;
        int left = 0, top = 0, w = 0, h = 0;
        bool isPrimary = false;
        std::string pnpId = GetMonitorGeometryAndPnpId(hMonitor, gdiDev, left, top, w, h, isPrimary);
        items->push_back({ hMonitor, gdiDev, pnpId, left, top, w, h, isPrimary });
        return TRUE;
    };

    EnumDisplayMonitors(nullptr, nullptr, enumProc, reinterpret_cast<LPARAM>(&enumItems));

    std::unordered_set<std::string> ccdInternalGdi;
    std::unordered_set<std::string> ccdInternalPnp;
    std::string ccdFirstInternalGdi;
    const bool hasCcd = QueryActiveInternalDisplays(ccdInternalGdi, ccdInternalPnp, ccdFirstInternalGdi);

    std::vector<BoundPhysicalMonitor> boundList;
    int ddcIndex = 0;

    std::vector<DisplayDeviceItem> prevMonitors;
    std::unordered_map<std::string, std::string> friendlyNamesSnap;
    std::unordered_map<std::string, std::vector<int>> colorPresetsSnap;
    std::unordered_map<std::string, std::vector<int>> inputSourcesSnap;
    std::string savedInternalPnpSnap;
    int intC = 50, intR = 50, intG = 50, intB = 50;
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        prevMonitors = CurrentMonitors;
        friendlyNamesSnap = SavedFriendlyNames;
        colorPresetsSnap = SavedColorPresets;
        inputSourcesSnap = SavedInputSources;
        savedInternalPnpSnap = SavedInternalPnpId;
        intC = internalContrast;
        intR = internalGainR;
        intG = internalGainG;
        intB = internalGainB;
    }

    auto resolveFriendlyName = [&](const std::string& pnp, const std::string& fallback) -> std::string {
        if (!pnp.empty()) {
            auto itFn = friendlyNamesSnap.find(pnp);
            if (itFn != friendlyNamesSnap.end() && !itFn->second.empty()) return itFn->second;
        }
        return fallback;
    };

    auto makeBound = [&](std::string id, HANDLE hPhys, std::shared_ptr<std::vector<PHYSICAL_MONITOR>> monSet,
                         std::string gdiDev, std::string pnp, std::string name,
                         int left, int top, int width, int height, bool isPrimary, bool isInternal, int initBright) {
        BoundPhysicalMonitor b;
        b.id = std::move(id);
        b.hPhys = hPhys;
        b.monitorSet = std::move(monSet);
        b.gdiDevice = std::move(gdiDev);
        b.pnpId = std::move(pnp);
        b.name = std::move(name);
        b.left = left;
        b.top = top;
        b.width = width;
        b.height = height;
        b.isPrimary = isPrimary;
        b.isInternal = isInternal;
        b.initialBrightness = initBright;
        return b;
    };

    try {
        for (size_t mIdx = 0; mIdx < enumItems.size(); mIdx++) {
            const auto& raw = enumItems[mIdx];

            bool isInternalMatch = false;
            if (hasCcd) {
                const std::string lowerGdi = ToLowerAscii(raw.gdiDev);
                const std::string lowerPnp = ToLowerAscii(raw.pnpId);
                isInternalMatch =
                    (!lowerGdi.empty() && ccdInternalGdi.count(lowerGdi) > 0) ||
                    (!lowerPnp.empty() && ccdInternalPnp.count(lowerPnp) > 0);
            } else {
                isInternalMatch = (!savedInternalPnpSnap.empty() && EqualsCaseInsensitive(savedInternalPnpSnap, raw.pnpId));
            }

            uint8_t curLcd = 50;
            if (isInternalMatch && QueryLcdBrightness(curLcd) == 0) {
                if (!raw.pnpId.empty()) {
                    savedInternalPnpSnap = raw.pnpId;
                    std::lock_guard<std::mutex> lock(SyncMutex);
                    SavedInternalPnpId = raw.pnpId;
                }
                std::string canonicalId = !raw.pnpId.empty() ? raw.pnpId : (!raw.gdiDev.empty() ? raw.gdiDev : "internal");
                boundList.push_back(makeBound(
                    std::move(canonicalId), nullptr, nullptr, raw.gdiDev, raw.pnpId,
                    resolveFriendlyName(raw.pnpId, "Internal Display"),
                    raw.left, raw.top, raw.width, raw.height, raw.isPrimary, true, (int)curLcd));
                ddcIndex++;
                continue;
            }

            DWORD count = 0;
            if (GetNumberOfPhysicalMonitorsFromHMONITOR(raw.hMonitor, &count) && count > 0) {
                auto* rawVec = new std::vector<PHYSICAL_MONITOR>(count);
                if (GetPhysicalMonitorsFromHMONITOR(raw.hMonitor, count, rawVec->data())) {
                    std::shared_ptr<std::vector<PHYSICAL_MONITOR>> physSet(rawVec, DestroyPhysicalMonitorVec);
                    for (DWORD i = 0; i < count; i++) {
                        std::string canonicalId = !raw.pnpId.empty() ? raw.pnpId : (!raw.gdiDev.empty() ? raw.gdiDev : ("mon_" + std::to_string(ddcIndex)));
                        BoundPhysicalMonitor b = makeBound(
                            canonicalId, (*physSet)[i].hPhysicalMonitor, physSet, raw.gdiDev, raw.pnpId,
                            resolveFriendlyName(raw.pnpId, "External Display"),
                            raw.left, raw.top, raw.width, raw.height, raw.isPrimary, false, -1);
                        std::string presetCacheKey = ToLowerAscii(!b.pnpId.empty() ? b.pnpId : b.id);
                        if (!presetCacheKey.empty()) {
                            auto itCap = colorPresetsSnap.find(presetCacheKey);
                            if (itCap != colorPresetsSnap.end()) {
                                b.supportedColorPresets = itCap->second;
                            }
                            auto itIn = inputSourcesSnap.find(presetCacheKey);
                            if (itIn != inputSourcesSnap.end()) {
                                b.supportedInputSources = itIn->second;
                            }
                        }
                        boundList.push_back(std::move(b));
                        ddcIndex++;
                    }
                } else {
                    delete rawVec;
                }
            }
        }

        bool hasInternalBound = false;
        for (const auto& b : boundList) {
            if (b.isInternal) { hasInternalBound = true; break; }
        }
        const bool shouldSynthesizeInternal = !hasInternalBound && (!ccdInternalGdi.empty() || !ccdInternalPnp.empty() || (!hasCcd && !savedInternalPnpSnap.empty()));
        if (shouldSynthesizeInternal) {
            uint8_t curLcd = 50;
            if (QueryLcdBrightness(curLcd) == 0) {
                std::string intPnp = !savedInternalPnpSnap.empty() ? savedInternalPnpSnap : "Internal_Panel";
                std::string intGdi = ccdFirstInternalGdi;
                if (intGdi.empty()) {
                    for (const auto& raw : enumItems) {
                        if (raw.isPrimary && !raw.gdiDev.empty()) {
                            intGdi = raw.gdiDev;
                            break;
                        }
                    }
                }
                int intLeft = 0, intTop = 0;
                int intWidth = 0, intHeight = 0;
                bool intPrimary = false;
                for (const auto& raw : enumItems) {
                    if (!intGdi.empty() && raw.gdiDev == intGdi) {
                        intLeft = raw.left;
                        intTop = raw.top;
                        intWidth = raw.width;
                        intHeight = raw.height;
                        intPrimary = raw.isPrimary;
                        break;
                    }
                }
                boundList.push_back(makeBound(
                    intPnp, nullptr, nullptr, std::move(intGdi), intPnp,
                    resolveFriendlyName(savedInternalPnpSnap, "Internal Display"),
                    intLeft, intTop, intWidth, intHeight, intPrimary, true, (int)curLcd));
            }
        }

        std::vector<DisplayDeviceItem> initialDevList;
        initialDevList.reserve(boundList.size());
        std::vector<bool> usedPrev(prevMonitors.size(), false);
        for (const auto& b : boundList) {
            DisplayDeviceItem item;
            item.id = b.id;
            item.pnpId = b.pnpId;
            item.gdiDevice = b.gdiDevice;
            item.name = b.name;
            item.left = b.left;
            item.top = b.top;
            item.width = b.width;
            item.height = b.height;
            item.isPrimary = b.isPrimary;
            item.isInternal = b.isInternal;
            if (b.isInternal) {
                item.brightness = b.initialBrightness;
                item.contrast = intC;
                item.gainR = intR;
                item.gainG = intG;
                item.gainB = intB;
            } else {
                int bestPrevIdx = -1;
                for (size_t pIdx = 0; pIdx < prevMonitors.size(); pIdx++) {
                    if (usedPrev[pIdx] || prevMonitors[pIdx].isInternal) continue;
                    const auto& prev = prevMonitors[pIdx];
                    const bool idMatch = (!b.id.empty() && prev.id == b.id) || (!b.pnpId.empty() && prev.pnpId == b.pnpId);
                    if (!idMatch) continue;
                    if (!b.gdiDevice.empty() && prev.gdiDevice == b.gdiDevice) {
                        bestPrevIdx = (int)pIdx;
                        break;
                    }
                    if (bestPrevIdx < 0) bestPrevIdx = (int)pIdx;
                }
                if (bestPrevIdx >= 0) {
                    usedPrev[(size_t)bestPrevIdx] = true;
                    const auto& prev = prevMonitors[(size_t)bestPrevIdx];
                    item.brightness = prev.brightness;
                    item.contrast = prev.contrast;
                    item.gainR = prev.gainR;
                    item.gainG = prev.gainG;
                    item.gainB = prev.gainB;
                    item.inputSource = prev.inputSource;
                    item.colorPreset = prev.colorPreset;
                    item.overdrive = prev.overdrive;
                    item.strobing = prev.strobing;
                    item.freeSync = prev.freeSync;
                    item.dcr = prev.dcr;
                    item.vcpMask = prev.vcpMask;
                    item.colorPresets = prev.colorPresets;
                    item.inputSources = prev.inputSources;
                    if (item.name == "External Display" && !prev.name.empty()) {
                        item.name = prev.name;
                    }
                }
            }
            if (!b.supportedColorPresets.empty()) {
                item.colorPresets = b.supportedColorPresets;
            }
            if (!b.supportedInputSources.empty()) {
                item.inputSources = b.supportedInputSources;
            }
            initialDevList.push_back(std::move(item));
        }

        std::vector<BoundPhysicalMonitor> oldBound;
        {
            std::lock_guard<std::mutex> lock(SyncMutex);
            oldBound = std::move(BoundMonitors);
            BoundMonitors = std::move(boundList);
            CurrentMonitors = std::move(initialDevList);
        }
        oldBound.clear();
        if (signalWake && WakeSignal) SetEvent(WakeSignal);
    } catch (...) {
        // BoundMonitors elements release handles automatically via shared_ptr custom deleter.
    }
}

bool FindBoundTargetLocked(const std::string& monitorId, const std::string& pnpId, const std::string& gdiDev, bool isInt, BoundPhysicalMonitor& outTarget) {
    if (BoundMonitors.empty()) return false;
    for (const auto& b : BoundMonitors) {
        if (!monitorId.empty() && b.id == monitorId) { outTarget = b; return true; }
        if (!pnpId.empty() && b.pnpId == pnpId) { outTarget = b; return true; }
        if (!gdiDev.empty() && b.gdiDevice == gdiDev) { outTarget = b; return true; }
    }
    if (isInt) {
        for (const auto& b : BoundMonitors) {
            if (b.isInternal) { outTarget = b; return true; }
        }
    }
    return false;
}

template <typename Fn>
bool ExecuteWithReprobe(BoundPhysicalMonitor& target, bool& hasTarget, Fn&& action) {
    if (!hasTarget) return false;
    if (action(target.hPhys)) return true;

    std::string tId = target.id;
    std::string tPnp = target.pnpId;
    std::string tGdi = target.gdiDevice;
    bool tInt = target.isInternal;

    {
        std::lock_guard<std::mutex> pLock(ProbeMutex);
        BindPhysicalMonitors(false);
    }
    {
        std::lock_guard<std::mutex> sLock(SyncMutex);
        hasTarget = FindBoundTargetLocked(tId, tPnp, tGdi, tInt, target);
    }
    if (!hasTarget) return false;
    bool retryOk = action(target.hPhys);
    RequestEmpiricalProbe(CompletedProbeId.load(), false);
    return retryOk;
}

bool WriteVcpWithRetry(BoundPhysicalMonitor& target, bool& hasTarget, uint8_t code, uint32_t val) {
    return ExecuteWithReprobe(target, hasTarget, [&](HANDLE hPhys) {
        return SetVCPFeature(hPhys, code, val) != FALSE;
    });
}

bool SetBrightnessTiered(BoundPhysicalMonitor& target, bool& hasTarget, int val) {
    DWORD v = (DWORD)ClampPercent(val);
    return ExecuteWithReprobe(target, hasTarget, [&](HANDLE hPhys) {
        return (SetMonitorBrightness(hPhys, v) != FALSE) || (SetVCPFeature(hPhys, ProfileConfig::Monitor.vcpBrightness, v) != FALSE);
    });
}

bool SetContrastTiered(BoundPhysicalMonitor& target, bool& hasTarget, int val) {
    DWORD v = (DWORD)ClampPercent(val);
    return ExecuteWithReprobe(target, hasTarget, [&](HANDLE hPhys) {
        return (SetMonitorContrast(hPhys, v) != FALSE) || (SetVCPFeature(hPhys, ProfileConfig::Monitor.vcpContrast, v) != FALSE);
    });
}

bool SetGainTiered(BoundPhysicalMonitor& target, bool& hasTarget, MC_GAIN_TYPE gainType, uint8_t vcpCode, int val) {
    DWORD v = (DWORD)ClampPercent(val);
    return ExecuteWithReprobe(target, hasTarget, [&](HANDLE hPhys) {
        return (SetMonitorRedGreenOrBlueGain(hPhys, gainType, v) != FALSE) || (SetVCPFeature(hPhys, vcpCode, v) != FALSE);
    });
}

template <typename Fn>
void UpdateMonitorLocked(const std::string& targetId, Fn&& fn) {
    std::lock_guard<std::mutex> lock(SyncMutex);
    for (auto& m : CurrentMonitors) {
        if (m.id == targetId) {
            fn(m);
            break;
        }
    }
}

bool ApplyControl(const std::string& monitorId, const std::string& control, int val,
                  const std::string& pnpId = "", const std::string& gdiDev = "", bool isInt = false) {
    BoundPhysicalMonitor target;
    bool hasTarget = false;
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        hasTarget = FindBoundTargetLocked(monitorId, pnpId, gdiDev, isInt, target);
    }
    bool reboundMissing = false;
    if (!hasTarget) {
        std::lock_guard<std::mutex> pLock(ProbeMutex);
        {
            std::lock_guard<std::mutex> sLock(SyncMutex);
            hasTarget = FindBoundTargetLocked(monitorId, pnpId, gdiDev, isInt, target);
        }
        if (!hasTarget) {
            BindPhysicalMonitors(false);
            std::lock_guard<std::mutex> sLock(SyncMutex);
            hasTarget = FindBoundTargetLocked(monitorId, pnpId, gdiDev, isInt, target);
            reboundMissing = hasTarget;
        }
    }

    std::string ctrl;
    for (char c : control) {
        if (c != '_') ctrl.push_back(AsciiLower(c));
    }

    if (hasTarget && target.isInternal) {
        if (ctrl == "brightness") {
            uint8_t bVal = (uint8_t)ClampPercent(val);
            bool ok = (SetLcdBrightnessKernel(bVal) == 0);
            if (!ok) ok = InvokeWmiSetBrightness(bVal);
            if (!ok && !target.gdiDevice.empty()) {
                int intC, intR, intG, intB;
                {
                    std::lock_guard<std::mutex> lock(SyncMutex);
                    intC = internalContrast; intR = internalGainR; intG = internalGainG; intB = internalGainB;
                }
                ok = ApplyInternalCalibrationRamp(target.gdiDevice, intC, intR, intG, intB, (int)bVal);
            }
            if (ok) {
                std::lock_guard<std::mutex> lock(SyncMutex);
                for (auto& m : CurrentMonitors) {
                    if (m.isInternal || m.id == target.id) {
                        m.brightness = val;
                        break;
                    }
                }
            }
            return ok;
        } else if (ctrl == "contrast" || ctrl == "gainr" || ctrl == "gaing" || ctrl == "gainb") {
            SetInternalDisplayCalibration(
                ctrl == "contrast" ? val : -1,
                ctrl == "gainr" ? val : -1,
                ctrl == "gaing" ? val : -1,
                ctrl == "gainb" ? val : -1);
            return true;
        }
        return false;
    }

    if (!hasTarget) return false;

    const auto quirk = ProfileConfig::Monitor.getQuirkForPnp(target.pnpId);
    const bool eaIsDcr = (quirk.eaRole == "dcr");
    bool ddcOk = false;
    if (ctrl == "brightness") {
        ddcOk = SetBrightnessTiered(target, hasTarget, val);
        if (!ddcOk && hasTarget && !target.gdiDevice.empty()) {
            ddcOk = ApplyInternalCalibrationRamp(target.gdiDevice, 50, 50, 50, 50, val);
        }
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.brightness = val; });
    } else if (ctrl == "contrast") {
        ddcOk = SetContrastTiered(target, hasTarget, val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.contrast = val; });
    } else if (ctrl == "gainr") {
        ddcOk = SetGainTiered(target, hasTarget, MC_RED_GAIN, ProfileConfig::Monitor.vcpGainR, val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.gainR = val; });
    } else if (ctrl == "gaing") {
        ddcOk = SetGainTiered(target, hasTarget, MC_GREEN_GAIN, ProfileConfig::Monitor.vcpGainG, val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.gainG = val; });
    } else if (ctrl == "gainb") {
        ddcOk = SetGainTiered(target, hasTarget, MC_BLUE_GAIN, ProfileConfig::Monitor.vcpGainB, val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.gainB = val; });
    } else if (ctrl == "colorpreset") {
        int targetVal = val;
        if (!target.supportedColorPresets.empty()) {
            auto hasCode = [&](int code) {
                return std::find(target.supportedColorPresets.begin(), target.supportedColorPresets.end(), code) != target.supportedColorPresets.end();
            };
            if (!hasCode(targetVal)) {
                if (targetVal == 11 && hasCode(12)) targetVal = 12;
                else if (targetVal == 12 && hasCode(11)) targetVal = 11;
                else return false;
            }
        }
        ddcOk = WriteVcpWithRetry(target, hasTarget, ProfileConfig::Monitor.vcpColorPreset, (uint32_t)targetVal);
        if (ddcOk && hasTarget) {
            int rG = -1, gG = -1, bG = -1;
            if (targetVal == 11 || targetVal == 12) {
                MC_VCP_CODE_TYPE pv;
                DWORD cur = 0, mx = 0;
                HANDLE hp = target.hPhys;
                if (GetVCPFeatureAndVCPFeatureReply(hp, ProfileConfig::Monitor.vcpGainR, &pv, &cur, &mx)) rG = (int)cur;
                if (GetVCPFeatureAndVCPFeatureReply(hp, ProfileConfig::Monitor.vcpGainG, &pv, &cur, &mx)) gG = (int)cur;
                if (GetVCPFeatureAndVCPFeatureReply(hp, ProfileConfig::Monitor.vcpGainB, &pv, &cur, &mx)) bG = (int)cur;
            }
            UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) {
                m.colorPreset = targetVal;
                if (rG >= 0) m.gainR = rG;
                if (gG >= 0) m.gainG = gG;
                if (bG >= 0) m.gainB = bG;
            });
        }
    } else if (ctrl == "inputsource") {
        ddcOk = WriteVcpWithRetry(target, hasTarget, ProfileConfig::Monitor.vcpInputSource, (uint32_t)val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.inputSource = val; });
    } else if (ctrl == "overdrive") {
        ddcOk = WriteVcpWithRetry(target, hasTarget, ProfileConfig::Monitor.vcpOverdrive, (uint32_t)val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.overdrive = val; });
    } else if (ctrl == "strobing") {
        uint8_t mprtCode = quirk.mprtVcp ? quirk.mprtVcp : ProfileConfig::Monitor.vcpMprtEf;
        ddcOk = WriteVcpWithRetry(target, hasTarget, mprtCode, (uint32_t)val);
        if (!ddcOk && hasTarget) {
            uint8_t altCode = (mprtCode == ProfileConfig::Monitor.vcpMprtE5)
                ? ProfileConfig::Monitor.vcpMprtEf
                : ProfileConfig::Monitor.vcpMprtE5;
            ddcOk = WriteVcpWithRetry(target, hasTarget, altCode, (uint32_t)val);
        }
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.strobing = val; });
    } else if (ctrl == "freesync") {
        if (hasTarget && (quirk.freeSyncReadOnly || eaIsDcr)) return false;
        ddcOk = WriteVcpWithRetry(target, hasTarget, ProfileConfig::Monitor.vcpVendorEa, (uint32_t)val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.freeSync = val; });
    } else if (ctrl == "dcr") {
        if (!hasTarget || !eaIsDcr) return false;
        ddcOk = WriteVcpWithRetry(target, hasTarget, ProfileConfig::Monitor.vcpVendorEa, (uint32_t)val);
        if (ddcOk && hasTarget) UpdateMonitorLocked(target.id, [&](DisplayDeviceItem& m) { m.dcr = val; });
    }
    if (reboundMissing) {
        RequestEmpiricalProbe(CompletedProbeId.load(), false);
    }
    return ddcOk;
}

void ReadTelemetryFeatures(bool forceFullDiscovery = false) {
    std::vector<BoundPhysicalMonitor> snapshot;
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        snapshot = BoundMonitors;
    }

    std::vector<TelemetryUpdateItem> updates(snapshot.size());
    std::vector<std::thread> threads;

    auto probeInternal = [&](size_t idx) {
        const auto& bound = snapshot[idx];
        auto& u = updates[idx];
        if (!bound.pnpId.empty()) {
            u.friendlyName = GetMonitorFriendlyNameFromEdid(bound.pnpId);
        }
        uint8_t curLcd = u.curLcd > 0 ? u.curLcd : 50;
        if (QueryLcdBrightness(curLcd) == 0) {
            u.curLcd = curLcd;
        }
        u.vcpMask = 0;
    };

    auto probeExternal = [&](size_t idx) {
        const auto& bound = snapshot[idx];
        auto& u = updates[idx];
        HANDLE hPhys = bound.hPhys;
        MC_VCP_CODE_TYPE pvct;
        DWORD vCur = 0, vMax = 0, hlMin = 0, hlCur = 0, hlMax = 0;
        bool hasBright = false; DWORD brightCur = 0, brightMax = 0;
        bool hasContrast = false; DWORD contrastCur = 0, contrastMax = 0;
        bool hasPreset = false; DWORD presetCur = 0, presetMax = 0;
        bool hasPrev = false; DWORD prevCur = 0, prevMax = 0;
        int discoveredMask = 0;

        // 1. Empirical Brightness (always probed; allows initial stdin config time to populate VCP mask cache)
        if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpBrightness, &pvct, &vCur, &vMax)) {
            u.brightVal = (int)vCur;
            hasBright = true; brightCur = vCur; brightMax = vMax;
            hasPrev = true; prevCur = vCur; prevMax = vMax;
        } else if (GetMonitorBrightness(hPhys, &hlMin, &hlCur, &hlMax)) {
            u.brightVal = (int)hlCur;
            hasBright = true; brightCur = hlCur; brightMax = hlMax;
            hasPrev = true; prevCur = hlCur; prevMax = hlMax;
        }

        int cachedMask = -1;
        bool needCapPresets = forceFullDiscovery;
        bool needCapInputs = forceFullDiscovery;
        std::string capCacheKey = ToLowerAscii(!bound.pnpId.empty() ? bound.pnpId : bound.id);
        u.capCacheKey = capCacheKey;
        {
            std::lock_guard<std::mutex> lock(SyncMutex);
            if (!forceFullDiscovery && !capCacheKey.empty()) {
                auto itMask = SavedVcpMasks.find(capCacheKey);
                if (itMask != SavedVcpMasks.end() && itMask->second >= 0) {
                    cachedMask = itMask->second;
                }
                auto itCap = SavedColorPresets.find(capCacheKey);
                if (itCap != SavedColorPresets.end()) {
                    u.colorPresets = itCap->second;
                    u.hasColorPresets = true;
                } else {
                    needCapPresets = true;
                }
                auto itIn = SavedInputSources.find(capCacheKey);
                if (itIn != SavedInputSources.end()) {
                    u.inputSources = itIn->second;
                    u.hasInputSources = true;
                } else {
                    needCapInputs = true;
                }
            } else {
                needCapPresets = true;
                needCapInputs = true;
            }
        }
        bool hasMask = (cachedMask >= 0);

        // 2. Empirical Color Preset (slow MCCS capabilities run async post-probe if uncached)
        if (!hasMask || (cachedMask & VCP_MASK_COLOR_PRESET) != 0) {
            if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpColorPreset, &pvct, &vCur, &vMax)) {
                u.preset = (int)vCur;
                discoveredMask |= VCP_MASK_COLOR_PRESET;
                hasPreset = true; presetCur = vCur; presetMax = vMax;
                hasPrev = true; prevCur = vCur; prevMax = vMax;
                if ((needCapPresets || needCapInputs) && !capCacheKey.empty()) {
                    u.needCapDiscovery = true;
                }
            }
        }

        // 3. Empirical RGB Gains when User/Custom mode active (or preset unavailable)
        if ((!hasMask || (cachedMask & VCP_MASK_COLOR_PRESET) != 0) && (u.preset == 11 || u.preset == 12 || u.preset < 0)) {
            if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpGainR, &pvct, &vCur, &vMax)) {
                u.rGain = (int)vCur; discoveredMask |= VCP_MASK_RGB_GAINS; hasPrev = true; prevCur = vCur; prevMax = vMax;
            } else if (GetMonitorRedGreenOrBlueGain(hPhys, MC_RED_GAIN, &hlMin, &hlCur, &hlMax)) {
                u.rGain = (int)hlCur; discoveredMask |= VCP_MASK_RGB_GAINS; hasPrev = true; prevCur = hlCur; prevMax = hlMax;
            }

            if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpGainG, &pvct, &vCur, &vMax)) {
                u.gGain = (int)vCur; discoveredMask |= VCP_MASK_RGB_GAINS; hasPrev = true; prevCur = vCur; prevMax = vMax;
            } else if (GetMonitorRedGreenOrBlueGain(hPhys, MC_GREEN_GAIN, &hlMin, &hlCur, &hlMax)) {
                u.gGain = (int)hlCur; discoveredMask |= VCP_MASK_RGB_GAINS; hasPrev = true; prevCur = hlCur; prevMax = hlMax;
            }

            if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpGainB, &pvct, &vCur, &vMax)) {
                u.bGain = (int)vCur; discoveredMask |= VCP_MASK_RGB_GAINS; hasPrev = true; prevCur = vCur; prevMax = vMax;
            } else if (GetMonitorRedGreenOrBlueGain(hPhys, MC_BLUE_GAIN, &hlMin, &hlCur, &hlMax)) {
                u.bGain = (int)hlCur; discoveredMask |= VCP_MASK_RGB_GAINS; hasPrev = true; prevCur = hlCur; prevMax = hlMax;
            }
        }

        if (!bound.pnpId.empty()) {
            u.friendlyName = GetMonitorFriendlyNameFromEdid(bound.pnpId);
        }

        // 4. Input Source & Vendor EA (mapped via monitor-profiles.json vendorQuirks)
        const auto quirk = ProfileConfig::Monitor.getQuirkForPnp(bound.pnpId);
        const bool eaIsDcr = (quirk.eaRole == "dcr");
        bool suspectInput = false;
        if (!hasMask || (cachedMask & VCP_MASK_INPUT_SOURCE) != 0) {
            if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpInputSource, &pvct, &vCur, &vMax)) {
                if (hasPrev && vCur == prevCur && vMax == prevMax) {
                    suspectInput = true;
                } else {
                    u.input = (int)vCur;
                    discoveredMask |= VCP_MASK_INPUT_SOURCE;
                    hasPrev = true; prevCur = vCur; prevMax = vMax;
                    if (needCapInputs && !capCacheKey.empty()) {
                        u.needCapDiscovery = true;
                    }
                }
            }
        }

        bool suspectEa = false;
        auto recordEaValue = [&](DWORD eaVal) {
            if (eaIsDcr) {
                u.dcr = (int)eaVal;
                discoveredMask |= VCP_MASK_DCR;
            } else {
                u.fs = (int)eaVal;
                discoveredMask |= VCP_MASK_FREESYNC;
            }
        };
        const int eaMaskBits = eaIsDcr ? VCP_MASK_DCR : VCP_MASK_FREESYNC;
        if (!hasMask || (cachedMask & eaMaskBits) != 0) {
            if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpVendorEa, &pvct, &vCur, &vMax)) {
                if (hasPrev && vCur == prevCur && vMax == prevMax) {
                    suspectEa = true;
                } else {
                    recordEaValue(vCur);
                    hasPrev = true; prevCur = vCur; prevMax = vMax;
                }
            }
        }

        // 5. Mandatory Contrast
        if (GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpContrast, &pvct, &vCur, &vMax)) {
            u.contrastVal = (int)vCur;
            hasContrast = true; contrastCur = vCur; contrastMax = vMax;
            hasPrev = true; prevCur = vCur; prevMax = vMax;
        } else if (GetMonitorContrast(hPhys, &hlMin, &hlCur, &hlMax)) {
            u.contrastVal = (int)hlCur;
            hasContrast = true; contrastCur = hlCur; contrastMax = hlMax;
            hasPrev = true; prevCur = hlCur; prevMax = hlMax;
        }

        if (suspectInput && hasPrev && GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpInputSource, &pvct, &vCur, &vMax)) {
            if (!(vCur == prevCur && vMax == prevMax)) {
                u.input = (int)vCur;
                discoveredMask |= VCP_MASK_INPUT_SOURCE;
                prevCur = vCur; prevMax = vMax;
                if (needCapInputs && !capCacheKey.empty()) {
                    u.needCapDiscovery = true;
                }
            }
        }

        if (suspectEa && hasPrev && GetVCPFeatureAndVCPFeatureReply(hPhys, ProfileConfig::Monitor.vcpVendorEa, &pvct, &vCur, &vMax)) {
            if (!(vCur == prevCur && vMax == prevMax)) {
                recordEaValue(vCur);
                prevCur = vCur; prevMax = vMax;
            }
        }

        auto readVerifiedVcp = [&](uint8_t code) -> int {
            MC_VCP_CODE_TYPE rPvct;
            DWORD rCur = 0, rMax = 0;
            if (!GetVCPFeatureAndVCPFeatureReply(hPhys, code, &rPvct, &rCur, &rMax)) {
                return -1;
            }
            if (hasPrev && rCur == prevCur && rMax == prevMax) {
                uint8_t probeCode = 0;
                if (hasContrast && !(prevCur == contrastCur && prevMax == contrastMax)) probeCode = ProfileConfig::Monitor.vcpContrast;
                else if (hasBright && !(prevCur == brightCur && prevMax == brightMax)) probeCode = ProfileConfig::Monitor.vcpBrightness;
                else if (hasPreset && !(prevCur == presetCur && prevMax == presetMax)) probeCode = ProfileConfig::Monitor.vcpColorPreset;
                if (probeCode != 0) {
                    MC_VCP_CODE_TYPE pPvct, vPvct;
                    DWORD pCur = 0, pMax = 0, v2Cur = 0, v2Max = 0;
                    if (GetVCPFeatureAndVCPFeatureReply(hPhys, probeCode, &pPvct, &pCur, &pMax)) {
                        if (!GetVCPFeatureAndVCPFeatureReply(hPhys, code, &vPvct, &v2Cur, &v2Max)) {
                            prevCur = pCur; prevMax = pMax;
                            return -1;
                        }
                        if (v2Cur == pCur && v2Max == pMax) {
                            prevCur = pCur; prevMax = pMax;
                            return -1;
                        }
                        rCur = v2Cur; rMax = v2Max;
                    }
                }
            }
            hasPrev = true; prevCur = rCur; prevMax = rMax;
            return (int)rCur;
        };

        // 6. Strobing/VRB & Overdrive (probe vendor-preferred mprtVcp first to avoid wasted DDC/CI failures)
        const uint8_t primaryMprt = quirk.mprtVcp ? quirk.mprtVcp : ProfileConfig::Monitor.vcpMprtEf;
        const int primaryMprtMask = (primaryMprt == ProfileConfig::Monitor.vcpMprtE5) ? VCP_MASK_VRB_E5 : VCP_MASK_VRB_EF;
        const uint8_t fallbackMprt = (primaryMprt == ProfileConfig::Monitor.vcpMprtE5) ? ProfileConfig::Monitor.vcpMprtEf : ProfileConfig::Monitor.vcpMprtE5;
        const int fallbackMprtMask = (fallbackMprt == ProfileConfig::Monitor.vcpMprtE5) ? VCP_MASK_VRB_E5 : VCP_MASK_VRB_EF;

        int strVal = -1;
        if (!hasMask || (cachedMask & primaryMprtMask) != 0) {
            strVal = readVerifiedVcp(primaryMprt);
            if (strVal >= 0) discoveredMask |= primaryMprtMask;
        }
        if (strVal < 0 && (!hasMask || (cachedMask & fallbackMprtMask) != 0)) {
            strVal = readVerifiedVcp(fallbackMprt);
            if (strVal >= 0) discoveredMask |= fallbackMprtMask;
        }
        if (strVal >= 0) {
            u.strobing = strVal;
        }

        if (!hasMask || (cachedMask & VCP_MASK_OVERDRIVE) != 0) {
            int odVal = readVerifiedVcp(ProfileConfig::Monitor.vcpOverdrive);
            if (odVal >= 0) {
                u.od = odVal;
                discoveredMask |= VCP_MASK_OVERDRIVE;
            }
        }

        if (quirk.freeSyncVcp != 0 && (!hasMask || (cachedMask & VCP_MASK_FREESYNC) != 0)) {
            int fsVal = readVerifiedVcp(quirk.freeSyncVcp);
            if (fsVal >= 0) {
                u.fs = fsVal;
                discoveredMask |= VCP_MASK_FREESYNC;
            }
        }

        u.vcpMask = discoveredMask;
    };

    std::vector<size_t> externalIndices;
    for (size_t i = 0; i < snapshot.size(); i++) {
        const auto& bound = snapshot[i];
        updates[i].id = bound.id;
        updates[i].isInternal = bound.isInternal;
        if (bound.isInternal && bound.initialBrightness >= 0) {
            updates[i].curLcd = (uint8_t)bound.initialBrightness;
        }
        if (bound.isInternal) {
            probeInternal(i);
        } else {
            externalIndices.push_back(i);
        }
    }

    if (!externalIndices.empty()) {
        for (size_t k = 0; k + 1 < externalIndices.size(); k++) {
            size_t idx = externalIndices[k];
            threads.emplace_back([&, idx]() { probeExternal(idx); });
        }
        probeExternal(externalIndices.back());
    }

    for (auto& t : threads) {
        if (t.joinable()) t.join();
    }

    if (EmiHost::ReadyEvent) WaitForSingleObject(EmiHost::ReadyEvent, INFINITE);
    if (NvmlHost::ReadyEvent) WaitForSingleObject(NvmlHost::ReadyEvent, INFINITE);

    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        for (const auto& u : updates) {
            if (u.id.empty()) continue;
            for (auto& m : CurrentMonitors) {
                if (m.id == u.id || (u.isInternal && m.isInternal)) {
                    if (!u.friendlyName.empty()) {
                        m.name = u.friendlyName;
                        if (!m.pnpId.empty()) SavedFriendlyNames[m.pnpId] = u.friendlyName;
                    }
                    std::string cacheKey = (!u.isInternal && (u.vcpMask >= 0 || u.hasColorPresets || u.hasInputSources))
                        ? ToLowerAscii(!m.pnpId.empty() ? m.pnpId : m.id) : std::string();
                    if (u.vcpMask >= 0) {
                        m.vcpMask = u.vcpMask;
                        if (!cacheKey.empty()) SavedVcpMasks[cacheKey] = u.vcpMask;
                    }
                    if (u.hasColorPresets && !u.isInternal) {
                        m.colorPresets = u.colorPresets;
                        if (!cacheKey.empty()) SavedColorPresets[cacheKey] = u.colorPresets;
                        for (auto& bm : BoundMonitors) {
                            if (bm.id == m.id) {
                                bm.supportedColorPresets = u.colorPresets;
                                break;
                            }
                        }
                    }
                    if (u.hasInputSources && !u.isInternal) {
                        m.inputSources = u.inputSources;
                        if (!cacheKey.empty()) SavedInputSources[cacheKey] = u.inputSources;
                        for (auto& bm : BoundMonitors) {
                            if (bm.id == m.id) {
                                bm.supportedInputSources = u.inputSources;
                                break;
                            }
                        }
                    }
                    if (u.isInternal) {
                        m.brightness = u.curLcd;
                        m.contrast = internalContrast;
                        m.gainR = internalGainR;
                        m.gainG = internalGainG;
                        m.gainB = internalGainB;
                    } else {
                        if (u.brightVal >= 0 || m.brightness < 0) m.brightness = u.brightVal;
                        if (u.contrastVal >= 0 || m.contrast < 0) m.contrast = u.contrastVal;
                        if (u.rGain >= 0 || m.gainR < 0) m.gainR = u.rGain;
                        if (u.gGain >= 0 || m.gainG < 0) m.gainG = u.gGain;
                        if (u.bGain >= 0 || m.gainB < 0) m.gainB = u.bGain;
                        if (u.preset >= 0 || m.colorPreset < 0) m.colorPreset = u.preset;
                        if (u.input >= 0 || m.inputSource < 0) m.inputSource = u.input;
                        if (u.od >= 0 || m.overdrive < 0) m.overdrive = u.od;
                        if (u.strobing >= 0 || m.strobing < 0) m.strobing = u.strobing;
                        if (u.fs >= 0 || m.freeSync < 0) m.freeSync = u.fs;
                        if (u.dcr >= 0 || m.dcr < 0) m.dcr = u.dcr;
                    }
                    break;
                }
            }
        }
        int pId = PendingProbeId.load();
        if (pId > CompletedProbeId.load()) CompletedProbeId.store(pId);
        HasProbed.store(true);
    }
    if (ProbeReadyEvent && !IsProbing.load()) SetEvent(ProbeReadyEvent);
    if (WakeSignal && !IsProbing.load()) SetEvent(WakeSignal);

    std::vector<std::string> missingCapKeys;
    for (const auto& u : updates) {
        if (!u.isInternal && u.needCapDiscovery && !u.capCacheKey.empty()) {
            if (std::find(missingCapKeys.begin(), missingCapKeys.end(), u.capCacheKey) == missingCapKeys.end()) {
                missingCapKeys.push_back(u.capCacheKey);
            }
        }
    }
    if (!missingCapKeys.empty() && IsRunning.load()) {
        RequestAsyncCapDiscovery(missingCapKeys);
    }
}

void UpdateColorPresetsLocked(const std::string& cacheKey, const std::vector<int>& presets) {
    SavedColorPresets[cacheKey] = presets;
    for (auto& bm : BoundMonitors) {
        std::string bKey = ToLowerAscii(!bm.pnpId.empty() ? bm.pnpId : bm.id);
        if (bKey == cacheKey) {
            bm.supportedColorPresets = presets;
        }
    }
    for (auto& cm : CurrentMonitors) {
        std::string mKey = ToLowerAscii(!cm.pnpId.empty() ? cm.pnpId : cm.id);
        if (mKey == cacheKey) {
            cm.colorPresets = presets;
        }
    }
}

void UpdateInputSourcesLocked(const std::string& cacheKey, const std::vector<int>& inputs) {
    SavedInputSources[cacheKey] = inputs;
    for (auto& bm : BoundMonitors) {
        std::string bKey = ToLowerAscii(!bm.pnpId.empty() ? bm.pnpId : bm.id);
        if (bKey == cacheKey) {
            bm.supportedInputSources = inputs;
        }
    }
    for (auto& cm : CurrentMonitors) {
        std::string mKey = ToLowerAscii(!cm.pnpId.empty() ? cm.pnpId : cm.id);
        if (mKey == cacheKey) {
            cm.inputSources = inputs;
        }
    }
}

void RequestAsyncCapDiscovery(const std::vector<std::string>& cacheKeys) {
    if (cacheKeys.empty() || !IsRunning.load()) return;
    bool shouldLaunch = false;
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        for (const auto& k : cacheKeys) {
            std::string lower = ToLowerAscii(k);
            if (!lower.empty() &&
                AttemptedCapKeys.count(lower) == 0 &&
                std::find(PendingCapKeys.begin(), PendingCapKeys.end(), lower) == PendingCapKeys.end()) {
                PendingCapKeys.push_back(std::move(lower));
            }
        }
        if (!PendingCapKeys.empty() && !IsCapDiscovering.load()) {
            IsCapDiscovering.store(true);
            shouldLaunch = true;
        }
    }
    if (!shouldLaunch) return;

    std::lock_guard<std::mutex> cLock(CapThreadMutex);
    if (CapThread.joinable()) CapThread.join();
    CapThread = std::thread([]() {
        while (IsRunning.load()) {
            std::vector<std::string> batch;
            {
                std::lock_guard<std::mutex> lock(SyncMutex);
                if (PendingCapKeys.empty()) {
                    IsCapDiscovering.store(false);
                    break;
                }
                batch = std::move(PendingCapKeys);
                PendingCapKeys.clear();
            }

            struct EnumCapItem {
                HMONITOR hMonitor;
                std::string cacheKey;
            };
            std::vector<EnumCapItem> targets;
            auto enumCapProc = [](HMONITOR hMon, HDC, LPRECT, LPARAM data) -> BOOL {
                auto* list = reinterpret_cast<std::vector<EnumCapItem>*>(data);
                std::string gdi;
                int l = 0, t = 0, w = 0, h = 0;
                bool isPrimary = false;
                std::string pnp = GetMonitorGeometryAndPnpId(hMon, gdi, l, t, w, h, isPrimary);
                std::string key = ToLowerAscii(!pnp.empty() ? pnp : gdi);
                if (!key.empty()) {
                    list->push_back({ hMon, std::move(key) });
                }
                return TRUE;
            };
            EnumDisplayMonitors(nullptr, nullptr, enumCapProc, reinterpret_cast<LPARAM>(&targets));

            for (const auto& wantKey : batch) {
                if (!IsRunning.load()) break;
                {
                    std::unique_lock<std::mutex> cLock(ControlQueueMutex);
                    ControlQueueCv.wait(cLock, []() {
                        return !IsRunning.load() || (!ControlWorkerBusy.load() && ControlQueueOrder.empty());
                    });
                }
                if (!IsRunning.load()) break;

                {
                    std::lock_guard<std::mutex> lock(SyncMutex);
                    AttemptedCapKeys.insert(wantKey);
                }

                HMONITOR matchHMon = nullptr;
                for (const auto& t : targets) {
                    if (t.cacheKey == wantKey) {
                        matchHMon = t.hMonitor;
                        break;
                    }
                }
                if (!matchHMon) continue;

                DWORD count = 0;
                if (!GetNumberOfPhysicalMonitorsFromHMONITOR(matchHMon, &count) || count == 0) continue;
                std::vector<PHYSICAL_MONITOR> physArr(count);
                if (!GetPhysicalMonitorsFromHMONITOR(matchHMon, count, physArr.data())) continue;

                std::vector<int> presets;
                std::vector<int> inputs;
                ReadMonitorCapabilities(physArr[0].hPhysicalMonitor, presets, inputs);
                DestroyPhysicalMonitors(count, physArr.data());

                if ((!presets.empty() || !inputs.empty()) && IsRunning.load()) {
                    std::lock_guard<std::mutex> lock(SyncMutex);
                    if (!presets.empty()) UpdateColorPresetsLocked(wantKey, presets);
                    if (!inputs.empty()) UpdateInputSourcesLocked(wantKey, inputs);
                    if (WakeSignal) SetEvent(WakeSignal);
                }
            }
        }
        {
            std::lock_guard<std::mutex> lock(SyncMutex);
            IsCapDiscovering.store(false);
        }
    });
}

void RequestEmpiricalProbe(int probeId, bool forceRebind) {
    {
        std::lock_guard<std::mutex> lock(SyncMutex);
        if (probeId > PendingProbeId.load()) PendingProbeId.store(probeId);
        if (forceRebind) {
            ForceRebindPending.store(true);
            ForceFullVcpDiscovery.store(true);
            AttemptedCapKeys.clear();
        }
        if (IsProbing.load()) {
            ProbePending.store(true);
            return;
        }
        IsProbing.store(true);
    }

    if (ProbeThread.joinable()) ProbeThread.join();

    ProbeThread = std::thread([]() {
        while (IsRunning.load()) {
            bool rebindNow = false;
            bool fullDiscNow = false;
            int targetProbeId = 0;
            {
                std::lock_guard<std::mutex> lock(SyncMutex);
                ProbePending.store(false);
                rebindNow = ForceRebindPending.load() || BoundMonitors.empty();
                fullDiscNow = ForceFullVcpDiscovery.load();
                ForceRebindPending.store(false);
                ForceFullVcpDiscovery.store(false);
                targetProbeId = PendingProbeId.load();
            }

            if (rebindNow) {
                std::lock_guard<std::mutex> pLock(ProbeMutex);
                if (!IsRunning.load()) break;
                BindPhysicalMonitors(false);
            }
            if (!IsRunning.load()) break;
            ReadTelemetryFeatures(fullDiscNow);

            {
                std::lock_guard<std::mutex> lock(SyncMutex);
                int highestPending = PendingProbeId.load();
                if (highestPending > CompletedProbeId.load()) CompletedProbeId.store(highestPending);
                else if (targetProbeId > CompletedProbeId.load()) CompletedProbeId.store(targetProbeId);
                HasProbed.store(true);
                if ((!ProbePending.load() && !ForceRebindPending.load()) || !IsRunning.load()) {
                    ProbePending.store(false);
                    IsProbing.store(false);
                    break;
                }
            }
        }
        {
            std::lock_guard<std::mutex> lock(SyncMutex);
            IsProbing.store(false);
            HasProbed.store(true);
        }
        if (ProbeReadyEvent) SetEvent(ProbeReadyEvent);
        if (WakeSignal) SetEvent(WakeSignal);
    });
}

bool ExtractJsonObjectBody(const std::string& json, const char* key, std::string& outBody) {
    size_t braceStart = FindJsonValueStart(json, key);
    if (braceStart == std::string::npos || json[braceStart] != '{') return false;
    int depth = 1;
    size_t pos = braceStart + 1;
    while (pos < json.size() && depth > 0) {
        if (json[pos] == '{') depth++;
        else if (json[pos] == '}') depth--;
        pos++;
    }
    if (depth != 0 || pos <= braceStart + 1) return false;
    outBody = json.substr(braceStart + 1, pos - braceStart - 2);
    return true;
}

void ApplyVcpMasksFromJson(const std::string& json) {
    std::string body;
    if (!ExtractJsonObjectBody(json, "vcpMasks", body)) return;
    std::unordered_map<std::string, int> parsed;
    size_t i = 0;
    while (i < body.size()) {
        size_t q1 = body.find('"', i);
        if (q1 == std::string::npos) break;
        size_t q2 = body.find('"', q1 + 1);
        if (q2 == std::string::npos) break;
        std::string mapKey = body.substr(q1 + 1, q2 - q1 - 1);
        TrimAscii(mapKey);
        size_t colon = body.find(':', q2 + 1);
        if (colon == std::string::npos) break;
        size_t valStart = colon + 1;
        while (valStart < body.size() && (body[valStart] == ' ' || body[valStart] == '\t' || body[valStart] == '\r' || body[valStart] == '\n')) valStart++;
        size_t valEnd = valStart;
        while (valEnd < body.size() && ((body[valEnd] >= '0' && body[valEnd] <= '9') || body[valEnd] == '-')) valEnd++;
        if (!mapKey.empty() && valEnd > valStart) {
            int v = std::atoi(body.substr(valStart, valEnd - valStart).c_str());
            if (v >= 0) parsed[ToLowerAscii(mapKey)] = v;
        }
        i = (valEnd > q2) ? valEnd : (q2 + 1);
    }

    if (!parsed.empty()) {
        std::lock_guard<std::mutex> lock(SyncMutex);
        for (const auto& kvp : parsed) {
            SavedVcpMasks[kvp.first] = kvp.second;
        }
    }
}

void ApplyIntArrayMapFromJson(const std::string& json, const char* keyName,
                              std::unordered_map<std::string, std::vector<int>>& outMap) {
    std::string body;
    if (!ExtractJsonObjectBody(json, keyName, body)) return;
    size_t i = 0;
    while (i < body.size()) {
        size_t q1 = body.find('"', i);
        if (q1 == std::string::npos) break;
        size_t q2 = body.find('"', q1 + 1);
        if (q2 == std::string::npos) break;
        std::string mapKey = body.substr(q1 + 1, q2 - q1 - 1);
        size_t arrStart = body.find('[', q2 + 1);
        if (arrStart == std::string::npos) break;
        size_t arrEnd = body.find(']', arrStart + 1);
        if (arrEnd == std::string::npos) break;
        if (!mapKey.empty()) {
            std::vector<int> vals;
            size_t p = arrStart + 1;
            while (p < arrEnd) {
                while (p < arrEnd && !(body[p] >= '0' && body[p] <= '9')) p++;
                if (p >= arrEnd) break;
                size_t numEnd = p;
                while (numEnd < arrEnd && body[numEnd] >= '0' && body[numEnd] <= '9') numEnd++;
                int v = std::atoi(body.substr(p, numEnd - p).c_str());
                if (std::find(vals.begin(), vals.end(), v) == vals.end()) {
                    vals.push_back(v);
                }
                p = numEnd;
            }
            if (!vals.empty()) {
                outMap[ToLowerAscii(mapKey)] = std::move(vals);
            }
        }
        i = arrEnd + 1;
    }
}

void ApplyColorPresetsFromJson(const std::string& json) {
    std::unordered_map<std::string, std::vector<int>> parsed;
    ApplyIntArrayMapFromJson(json, "colorPresetsMap", parsed);
    if (!parsed.empty()) {
        std::lock_guard<std::mutex> lock(SyncMutex);
        for (const auto& kvp : parsed) {
            UpdateColorPresetsLocked(kvp.first, kvp.second);
        }
    }
}

void ApplyInputSourcesFromJson(const std::string& json) {
    std::unordered_map<std::string, std::vector<int>> parsed;
    ApplyIntArrayMapFromJson(json, "inputSourcesMap", parsed);
    if (!parsed.empty()) {
        std::lock_guard<std::mutex> lock(SyncMutex);
        for (const auto& kvp : parsed) {
            UpdateInputSourcesLocked(kvp.first, kvp.second);
        }
    }
}

bool ReadExactStdin(HANDLE hIn, void* buf, DWORD count) {
    DWORD total = 0;
    uint8_t* p = reinterpret_cast<uint8_t*>(buf);
    while (total < count) {
        DWORD got = 0;
        if (!ReadFile(hIn, p + total, count - total, &got, nullptr) || got == 0) return false;
        total += got;
    }
    return true;
}

std::string NormalizeControlKey(const std::string& control) {
    std::string norm;
    norm.reserve(control.size());
    for (char c : control) {
        if (c != '_') norm.push_back(AsciiLower(c));
    }
    return norm;
}

void EnqueueControlWrite(PendingControlWrite cmd) {
    if (cmd.control.empty()) return;
    std::string targetKey = !cmd.pnpId.empty() ? cmd.pnpId : (!cmd.monitorId.empty() ? cmd.monitorId : cmd.gdiDevice);
    std::string slotKey = ToLowerAscii(targetKey) + "|" + NormalizeControlKey(cmd.control);
    {
        std::lock_guard<std::mutex> lock(ControlQueueMutex);
        auto it = ControlQueueMap.find(slotKey);
        if (it != ControlQueueMap.end()) {
            it->second = std::move(cmd);
        } else {
            ControlQueueOrder.push_back(slotKey);
            ControlQueueMap.emplace(std::move(slotKey), std::move(cmd));
        }
    }
    ControlQueueCv.notify_all();
}

void StartWorker() {
    HidHost::StartWorker();
    ControlThread = std::thread([]() {
        while (IsRunning.load()) {
            PendingControlWrite cmd;
            {
                std::unique_lock<std::mutex> lock(ControlQueueMutex);
                ControlQueueCv.wait(lock, []() {
                    return !IsRunning.load() || !ControlQueueOrder.empty();
                });
                if (!IsRunning.load()) break;
                std::string key = std::move(ControlQueueOrder.front());
                ControlQueueOrder.pop_front();
                auto it = ControlQueueMap.find(key);
                if (it == ControlQueueMap.end()) continue;
                cmd = std::move(it->second);
                ControlQueueMap.erase(it);
                ControlWorkerBusy.store(true);
            }
            ApplyControl(cmd.monitorId, cmd.control, cmd.value, cmd.pnpId, cmd.gdiDevice, cmd.isInternal);
            {
                std::lock_guard<std::mutex> lock(ControlQueueMutex);
                ControlWorkerBusy.store(false);
            }
            ControlQueueCv.notify_all();
        }
    });

    StdinThread = std::thread([]() {
        HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
        uint8_t lenBuf[4]{};
        bool isFirstPacket = true;
        while (IsRunning.load()) {
            if (!ReadExactStdin(hIn, lenBuf, 4)) break;
            if (isFirstPacket && lenBuf[0] == 0xEF && lenBuf[1] == 0xBB && lenBuf[2] == 0xBF) {
                lenBuf[0] = lenBuf[3];
                if (!ReadExactStdin(hIn, lenBuf + 1, 3)) break;
            }
            isFirstPacket = false;

            int32_t len = 0;
            std::memcpy(&len, lenBuf, 4);
            if (len <= 0 || len > 1024 * 1024) continue;

            std::string json((size_t)len, '\0');
            if (!ReadExactStdin(hIn, &json[0], (DWORD)len)) break;

            std::string action = ExtractJsonString(json, "action");
            if (action == "init_internal_display") {
                ApplyVcpMasksFromJson(json);
                ApplyColorPresetsFromJson(json);
                ApplyInputSourcesFromJson(json);
                int c = ExtractJsonInt(json, "contrast", -1);
                int r = ExtractJsonInt(json, "gainR", -1);
                int g = ExtractJsonInt(json, "gainG", -1);
                int b = ExtractJsonInt(json, "gainB", -1);
                SetInternalDisplayCalibration(c, r, g, b);
                if (!InitDisplayReceived.exchange(true)) {
                    RequestEmpiricalProbe(0, false);
                }
            } else if (action == "set_panel_control") {
                PendingControlWrite cmd;
                cmd.monitorId = ExtractJsonString(json, "monitorId");
                cmd.pnpId = ExtractJsonString(json, "pnpId");
                cmd.gdiDevice = ExtractJsonString(json, "gdiDevice");
                cmd.control = ExtractJsonString(json, "control");
                cmd.value = ExtractJsonInt(json, "value", 0);
                cmd.isInternal = ExtractJsonBool(json, "isInternal", false);
                if (!cmd.control.empty()) {
                    EnqueueControlWrite(std::move(cmd));
                }
            } else if (action == "wake") {
                if (WakeSignal) SetEvent(WakeSignal);
            } else if (action == "probe_monitors" || action == "refresh_monitors") {
                ApplyVcpMasksFromJson(json);
                ApplyColorPresetsFromJson(json);
                ApplyInputSourcesFromJson(json);
                int c = ExtractJsonInt(json, "contrast", -1);
                int r = ExtractJsonInt(json, "gainR", -1);
                int g = ExtractJsonInt(json, "gainG", -1);
                int b = ExtractJsonInt(json, "gainB", -1);
                if (c >= 0 || r >= 0 || g >= 0 || b >= 0) {
                    SetInternalDisplayCalibration(c, r, g, b);
                }
                InitDisplayReceived.store(true);
                int probeId = ExtractJsonInt(json, "probeId", 0);
                bool isRefresh = (action == "refresh_monitors");
                RequestEmpiricalProbe(probeId, isRefresh);
            } else if (action == "hid_query_keyboard" ||
                       action == "hid_query_mouse" ||
                       action == "hid_switch_mouse_config" ||
                       action == "hid_set_mouse_far_distance") {
                HidHost::EnqueueCommand(action, json);
            }
        }
        IsRunning.store(false);
        ControlQueueCv.notify_all();
        HidHost::SignalStop();
        if (ProbeReadyEvent) SetEvent(ProbeReadyEvent);
        if (WakeSignal) SetEvent(WakeSignal);
    });
}

void JoinWorkerThreads() {
    if (StdinThread.joinable()) {
        CancelSynchronousIo(reinterpret_cast<HANDLE>(StdinThread.native_handle()));
        StdinThread.join();
    }
    ControlQueueCv.notify_all();
    if (ControlThread.joinable()) {
        ControlThread.join();
    }
    if (ProbeThread.joinable()) {
        ProbeThread.join();
    }
    if (CapThread.joinable()) {
        CapThread.join();
    }
    HidHost::Shutdown();
}

struct CT_PROCESSOR_POWER_INFORMATION {
    ULONG Number;
    ULONG MaxMhz;
    ULONG CurrentMhz;
    ULONG MhzLimit;
    ULONG MaxIdleState;
    ULONG CurrentIdleState;
};

using CallNtPowerInfoFn = LONG (WINAPI*)(ULONG, PVOID, ULONG, PVOID, ULONG);
CallNtPowerInfoFn pCallNtPowerInformation = nullptr;

bool GetProcessorPowerInfo(DWORD numThreads, std::vector<CT_PROCESSOR_POWER_INFORMATION>& out) {
    if (!pCallNtPowerInformation) {
        HMODULE hPowr = LoadLibraryW(L"powrprof.dll");
        if (hPowr) pCallNtPowerInformation = (CallNtPowerInfoFn)GetProcAddress(hPowr, "CallNtPowerInformation");
    }
    if (!pCallNtPowerInformation) return false;
    DWORD count = numThreads > 0 ? numThreads : 1;
    if (out.size() < count) out.resize(count);
    return pCallNtPowerInformation(11, nullptr, 0, out.data(), count * (ULONG)sizeof(CT_PROCESSOR_POWER_INFORMATION)) == 0;
}

uint64_t FileTimeToUInt64(const FILETIME& ft) {
    return ((uint64_t)ft.dwHighDateTime << 32) | ft.dwLowDateTime;
}

uint64_t lastIdle = 0, lastKernel = 0, lastUser = 0;

int GetInstantCpuLoad() {
    FILETIME ftIdle{}, ftKernel{}, ftUser{};
    if (!GetSystemTimes(&ftIdle, &ftKernel, &ftUser)) return 0;
    uint64_t idle = FileTimeToUInt64(ftIdle);
    uint64_t kernel = FileTimeToUInt64(ftKernel);
    uint64_t user = FileTimeToUInt64(ftUser);
    if (lastKernel == 0 && lastUser == 0) {
        lastIdle = idle; lastKernel = kernel; lastUser = user;
        return 0;
    }
    uint64_t idDiff = idle - lastIdle;
    uint64_t sysDiff = (kernel - lastKernel) + (user - lastUser);
    lastIdle = idle; lastKernel = kernel; lastUser = user;
    if (sysDiff == 0) return 0;
    int util = (int)std::round((((double)(sysDiff - idDiff)) / (double)sysDiff) * 100.0);
    return std::max(0, std::min(100, util));
}

struct CT_PROCESS_BASIC_INFORMATION {
    void* Reserved1;
    void* PebBaseAddress;
    void* Reserved2[2];
    ULONG_PTR UniqueProcessId;
    ULONG_PTR InheritedFromUniqueProcessId;
};

using NtQueryInfoProcFn = LONG (WINAPI*)(HANDLE, int, PVOID, ULONG, PULONG);

int GetParentProcessId() {
    HMODULE hNtdll = GetModuleHandleW(L"ntdll.dll");
    if (!hNtdll) return -1;
    auto fn = (NtQueryInfoProcFn)GetProcAddress(hNtdll, "NtQueryInformationProcess");
    if (!fn) return -1;
    CT_PROCESS_BASIC_INFORMATION pbi{};
    ULONG retLen = 0;
    if (fn(GetCurrentProcess(), 0, &pbi, sizeof(pbi), &retLen) == 0) {
        return (int)pbi.InheritedFromUniqueProcessId;
    }
    return -1;
}

void AppendUsageField(std::string& sb, const char* key, double usedGB, double totalGB, int pct) {
    sb += '"';
    sb += key;
    sb += "\":\"";
    AppendFixed1(sb, usedGB);
    sb += " / ";
    AppendFixed1(sb, totalGB);
    sb += " GB (";
    AppendInt(sb, pct);
    sb += "%)\",";
}

std::string BuildTelemetryJson(
    const char* timestamp, int cpuClock, int cpuLoad, const std::string& peClock, double cpuPower, int cpuTemp,
    double igpuPower, const std::string& igpuRam, int cpuLimit,
    double ramUsedGB, double totalRamGB, int ramPct,
    double pageUsedGB, double totalPageGB, int pagePct,
    double commitUsedGB, double commitLimitGB, int commitPct,
    int gpuTemp, int coreClock, int memClock, double gpuPower,
    double vramUsedGB, double vramTotalGB, int vramPct, int gpuLoad,
    const std::string& pState, const std::string& vrmBrake, const std::string& hwThermal)
{
    std::string sb;
    sb.reserve(2048);
    sb += "{\"timestamp\":"; AppendEscapedJson(sb, timestamp); sb.push_back(',');
    sb += "\"cpuClock\":"; AppendInt(sb, cpuClock); sb.push_back(',');
    sb += "\"cpuLoad\":"; AppendInt(sb, cpuLoad); sb.push_back(',');
    sb += "\"peClock\":"; AppendEscapedJson(sb, peClock); sb.push_back(',');
    sb += "\"cpuPower\":"; AppendFixed1(sb, cpuPower); sb.push_back(',');
    sb += "\"cpuTemp\":"; AppendInt(sb, cpuTemp); sb.push_back(',');
    sb += "\"igpuPower\":"; AppendFixed1(sb, igpuPower); sb.push_back(',');
    sb += "\"igpuRam\":"; AppendEscapedJson(sb, igpuRam); sb.push_back(',');
    sb += "\"cpuLimit\":"; AppendInt(sb, cpuLimit); sb.push_back(',');
    AppendUsageField(sb, "ramUsed", ramUsedGB, totalRamGB, ramPct);
    AppendUsageField(sb, "pageUsed", pageUsedGB, totalPageGB, pagePct);
    AppendUsageField(sb, "commitUsed", commitUsedGB, commitLimitGB, commitPct);
    sb += "\"gpuTemp\":"; AppendInt(sb, gpuTemp); sb.push_back(',');
    sb += "\"coreClock\":"; AppendInt(sb, coreClock); sb.push_back(',');
    sb += "\"memClock\":"; AppendInt(sb, memClock); sb.push_back(',');
    sb += "\"gpuPower\":"; AppendFixed1(sb, gpuPower); sb.push_back(',');
    AppendUsageField(sb, "vramUsed", vramUsedGB, vramTotalGB, vramPct);
    sb += "\"gpuLoad\":"; AppendInt(sb, gpuLoad); sb.push_back(',');
    sb += "\"pState\":"; AppendEscapedJson(sb, pState); sb.push_back(',');
    sb += "\"vrmBrake\":"; AppendEscapedJson(sb, vrmBrake); sb.push_back(',');
    sb += "\"hwThermal\":"; AppendEscapedJson(sb, hwThermal); sb.push_back(',');
    sb += "\"nativeHid\":true,";
    sb += HasProbed.load() ? "\"hasProbed\":true," : "\"hasProbed\":false,";
    sb += IsProbing.load() ? "\"isProbing\":true," : "\"isProbing\":false,";
    sb += "\"probeId\":"; AppendInt(sb, CompletedProbeId.load()); sb.push_back(',');

    if (!HasProbed.load()) {
        sb += "\"monitors\":null}";
    } else {
        sb += "\"monitors\":[";
        std::lock_guard<std::mutex> lock(SyncMutex);
        for (size_t i = 0; i < CurrentMonitors.size(); i++) {
            if (i > 0) sb.push_back(',');
            const auto& m = CurrentMonitors[i];
            sb += "{\"id\":"; AppendEscapedJson(sb, m.id); sb.push_back(',');
            sb += "\"pnpId\":"; AppendEscapedJson(sb, m.pnpId); sb.push_back(',');
            sb += "\"gdiDevice\":"; AppendEscapedJson(sb, m.gdiDevice); sb.push_back(',');
            sb += "\"name\":"; AppendEscapedJson(sb, m.name); sb.push_back(',');
            sb += "\"left\":"; AppendInt(sb, m.left); sb.push_back(',');
            sb += "\"top\":"; AppendInt(sb, m.top); sb.push_back(',');
            sb += "\"width\":"; AppendInt(sb, m.width); sb.push_back(',');
            sb += "\"height\":"; AppendInt(sb, m.height); sb.push_back(',');
            sb += m.isPrimary ? "\"isPrimary\":true," : "\"isPrimary\":false,";
            sb += m.isInternal ? "\"isInternal\":true," : "\"isInternal\":false,";
            sb += "\"brightness\":"; AppendInt(sb, m.brightness); sb.push_back(',');
            sb += "\"contrast\":"; AppendInt(sb, m.contrast); sb.push_back(',');
            sb += "\"gainR\":"; AppendInt(sb, m.gainR); sb.push_back(',');
            sb += "\"gainG\":"; AppendInt(sb, m.gainG); sb.push_back(',');
            sb += "\"gainB\":"; AppendInt(sb, m.gainB); sb.push_back(',');
            sb += "\"inputSource\":"; AppendInt(sb, m.inputSource); sb.push_back(',');
            if (!m.inputSources.empty()) {
                sb += "\"inputSources\":[";
                for (size_t inIdx = 0; inIdx < m.inputSources.size(); inIdx++) {
                    if (inIdx > 0) sb.push_back(',');
                    AppendInt(sb, m.inputSources[inIdx]);
                }
                sb += "],";
            }
            sb += "\"colorPreset\":"; AppendInt(sb, m.colorPreset); sb.push_back(',');
            if (!m.colorPresets.empty()) {
                sb += "\"colorPresets\":[";
                for (size_t cpIdx = 0; cpIdx < m.colorPresets.size(); cpIdx++) {
                    if (cpIdx > 0) sb.push_back(',');
                    AppendInt(sb, m.colorPresets[cpIdx]);
                }
                sb += "],";
            }
            sb += "\"overdrive\":"; AppendInt(sb, m.overdrive); sb.push_back(',');
            sb += "\"strobing\":"; AppendInt(sb, m.strobing); sb.push_back(',');
            sb += "\"freeSync\":"; AppendInt(sb, m.freeSync); sb.push_back(',');
            const bool fsReadOnly = (!m.isInternal && ProfileConfig::Monitor.getQuirkForPnp(m.pnpId).freeSyncReadOnly);
            sb += fsReadOnly ? "\"freeSyncReadOnly\":true," : "\"freeSyncReadOnly\":false,";
            sb += "\"dcr\":"; AppendInt(sb, m.dcr); sb.push_back(',');
            sb += "\"vcpMask\":"; AppendInt(sb, m.vcpMask);
            sb.push_back('}');
        }
        sb += "]}";
    }
    return sb;
}

} // namespace MonitorController

static bool NvidiaSmiUnavailable = false;

static bool TryNvidiaSmiFallback(
    double& gpuTemp, int& coreClk, int& memClk, double& gpuWatt,
    double& vramUsedGB, double& vramTotalGB, int& vramPct, int& gpuLoad,
    std::string& pState, std::string& vrmBrake, std::string& hwThermal)
{
    if (NvidiaSmiUnavailable) return false;
    gpuTemp = 0.0; coreClk = 0; memClk = 0; gpuWatt = 0.0;
    vramUsedGB = 0.0; vramTotalGB = 0.0; vramPct = 0; gpuLoad = 0;
    pState = "Unknown"; vrmBrake = "Unknown"; hwThermal = "Unknown";

    SECURITY_ATTRIBUTES sa{ sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE };
    HANDLE rawRead = nullptr, rawWrite = nullptr;
    if (!CreatePipe(&rawRead, &rawWrite, &sa, 0)) return false;
    ScopedWinHandle hRead{ rawRead };
    ScopedWinHandle hWrite{ rawWrite };
    SetHandleInformation(hRead.h, HANDLE_FLAG_INHERIT, 0);

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdOutput = hWrite.h;
    si.hStdError = hWrite.h;

    wchar_t cmdLine[] = L"nvidia-smi --query-gpu=temperature.gpu,clocks.current.graphics,clocks.current.memory,power.draw,memory.used,memory.total,utilization.gpu,pstate,clocks_event_reasons.hw_power_brake_slowdown,clocks_event_reasons.hw_thermal_slowdown --format=csv,noheader,nounits";
    PROCESS_INFORMATION pi{};
    BOOL started = CreateProcessW(nullptr, cmdLine, nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
    hWrite.reset();

    if (!started) {
        DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) {
            NvidiaSmiUnavailable = true;
        }
        return false;
    }
    ScopedWinHandle hProc{ pi.hProcess };
    ScopedWinHandle hThread{ pi.hThread };

    std::string output;
    char buf[512];
    DWORD got = 0;
    while (ReadFile(hRead.h, buf, sizeof(buf) - 1, &got, nullptr) && got > 0) {
        output.append(buf, got);
    }
    hRead.reset();

    WaitForSingleObject(hProc.h, INFINITE);
    DWORD exitCode = 1;
    GetExitCodeProcess(hProc.h, &exitCode);

    if (exitCode != 0 || output.empty()) return false;
    size_t eol = output.find_first_of("\r\n");
    std::string line = (eol != std::string::npos) ? output.substr(0, eol) : output;

    std::vector<std::string> parts;
    size_t start = 0;
    while (start <= line.size()) {
        size_t comma = line.find(',', start);
        std::string item = (comma == std::string::npos) ? line.substr(start) : line.substr(start, comma - start);
        TrimAscii(item);
        parts.push_back(std::move(item));
        if (comma == std::string::npos) break;
        start = comma + 1;
    }

    if (parts.size() >= 10) {
        gpuTemp = std::atof(parts[0].c_str());
        coreClk = std::atoi(parts[1].c_str());
        memClk = std::atoi(parts[2].c_str());
        gpuWatt = std::atof(parts[3].c_str());
        double uMb = std::atof(parts[4].c_str());
        double tMb = std::atof(parts[5].c_str());
        vramUsedGB = std::round((uMb / 1024.0) * 10.0) / 10.0;
        vramTotalGB = std::round((tMb / 1024.0) * 10.0) / 10.0;
        vramPct = (tMb > 0.0) ? (int)std::round((uMb / tMb) * 100.0) : 0;
        gpuLoad = std::atoi(parts[6].c_str());
        pState = parts[7];
        vrmBrake = parts[8];
        hwThermal = parts[9];
        return true;
    }
    return false;
}

int main() {
    ProfileConfig::LoadProfilesFromDisk();
    MonitorController::WakeSignal = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    MonitorController::ProbeReadyEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);

    SYSTEM_INFO sysInfo{};
    GetSystemInfo(&sysInfo);
    int numThreads = (int)(sysInfo.dwNumberOfProcessors > 0 ? sysInfo.dwNumberOfProcessors : 1);
    int numPThreads = (numThreads > 16) ? (int)(numThreads * 0.6) : ((numThreads > 8) ? (int)(numThreads * 0.5) : numThreads);

    MonitorController::GetInstantCpuLoad();
    MonitorController::StartWorker();

    wchar_t sysDir[MAX_PATH]{};
    GetSystemDirectoryW(sysDir, MAX_PATH);
    std::wstring nvmlPath = std::wstring(sysDir) + L"\\nvml.dll";
    bool hasNvmlDll = (GetFileAttributesW(nvmlPath.c_str()) != INVALID_FILE_ATTRIBUTES);
    if (hasNvmlDll) {
        NvmlHost::StartInitAsync(std::move(nvmlPath));
    } else {
        NvmlHost::ReadyEvent = CreateEventW(nullptr, TRUE, TRUE, nullptr);
    }
    EmiHost::StartInitAsync();

    std::thread d3dInitThread([]() { D3dKmtHost::Init(); });

    HANDLE hParent = nullptr;
    int parentPid = MonitorController::GetParentProcessId();
    if (parentPid > 0) {
        hParent = OpenProcess(SYNCHRONIZE, FALSE, (DWORD)parentPid);
    }

    double totalRamGB = 16.0, ramUsedGB = 0.0;
    int ramPct = 0;
    double commitLimitGB = 16.0, commitUsedGB = 0.0, commitPct = 0.0;
    double totalPageGB = 8.5, pageUsedGB = 0.0, pagePct = 0.0;
    double igpuSharedMB = 0.0;

    MEMORYSTATUSEX memStat{};
    memStat.dwLength = sizeof(MEMORYSTATUSEX);
    if (GlobalMemoryStatusEx(&memStat)) {
        if (memStat.ullTotalPhys > 0) {
            totalRamGB = BytesToRoundedGB(memStat.ullTotalPhys);
            ramUsedGB = BytesToRoundedGB(memStat.ullTotalPhys - memStat.ullAvailPhys);
            ramPct = (int)memStat.dwMemoryLoad;
        }
        if (memStat.ullTotalPageFile > 0) {
            commitLimitGB = BytesToRoundedGB(memStat.ullTotalPageFile);
            commitUsedGB = BytesToRoundedGB(memStat.ullTotalPageFile - memStat.ullAvailPageFile);
            if (commitLimitGB > 0.0) commitPct = std::round((commitUsedGB / commitLimitGB) * 100.0);
        }
        if (memStat.ullTotalPageFile > memStat.ullTotalPhys) {
            totalPageGB = BytesToRoundedGB(memStat.ullTotalPageFile - memStat.ullTotalPhys);
        }
    }

    std::vector<MonitorController::CT_PROCESSOR_POWER_INFORMATION> ntCores((size_t)numThreads);
    int cpuClock = 0;
    int cpuUtil = 0;
    int cpuLimit = 100;
    double cpuPower = 0.0;
    double igpuPower = 0.0;
    double sinkTemp = 0.0;
    double cpuEstTemp = 0.0;
    double prevCpuP = 0.0;
    bool isFirstTick = true;
    int warmupTicks = 0;
    bool isGamingLoad = false;
    int loadStreak = 0;
    int idleStreak = 0;
    bool emiFallbackChecked = false;

    WaitForSingleObject(MonitorController::ProbeReadyEvent, INFINITE);
    ResetEvent(MonitorController::WakeSignal);

    while (MonitorController::IsRunning.load()) {
        if (hParent && WaitForSingleObject(hParent, 0) == WAIT_OBJECT_0) {
            MonitorController::IsRunning.store(false);
            break;
        }

        // 1. GPU telemetry (NVML 0ms or nvidia-smi fallback)
        double rawGpuTemp = 0.0, rawGpuWatt = 0.0, vramUsedGB = 0.0, vramTotalGB = 0.0;
        int gpuCoreClk = 0, gpuMemClk = 0, gpuLoad = 0, vramPct = 0;
        std::string pStateStr = "Unknown", vrmBrakeStr = "Not Active", hwThermalStr = "Not Active";

        if (NvmlHost::IsReady.load()) {
            unsigned int temp = 0, pwr = 0, core = 0, memC = 0, pStateVal = 0;
            unsigned long long throttleMask = 0;
            NvmlHost::NvmlUtilization util{};
            NvmlHost::NvmlMemory memInfo{};
            if (NvmlHost::GetTemperature) NvmlHost::GetTemperature(NvmlHost::DeviceHandle, 0, &temp);
            if (NvmlHost::GetPowerUsage) NvmlHost::GetPowerUsage(NvmlHost::DeviceHandle, &pwr);
            if (NvmlHost::GetUtilizationRates) NvmlHost::GetUtilizationRates(NvmlHost::DeviceHandle, &util);
            if (NvmlHost::GetMemoryInfo) NvmlHost::GetMemoryInfo(NvmlHost::DeviceHandle, &memInfo);
            if (NvmlHost::GetClockInfo) {
                NvmlHost::GetClockInfo(NvmlHost::DeviceHandle, 0, &core);
                NvmlHost::GetClockInfo(NvmlHost::DeviceHandle, 2, &memC);
            }
            if (NvmlHost::GetPerformanceState) NvmlHost::GetPerformanceState(NvmlHost::DeviceHandle, &pStateVal);
            if (NvmlHost::GetClocksThrottleReasons) NvmlHost::GetClocksThrottleReasons(NvmlHost::DeviceHandle, &throttleMask);

            rawGpuTemp = (double)temp;
            rawGpuWatt = std::round((pwr / 1000.0) * 10.0) / 10.0;
            gpuCoreClk = (int)core;
            gpuMemClk = (int)memC;
            gpuLoad = (int)util.gpu;
            pStateStr = "P" + std::to_string(pStateVal);
            vramUsedGB = BytesToRoundedGB(memInfo.used);
            vramTotalGB = BytesToRoundedGB(memInfo.total);
            vramPct = (memInfo.total > 0) ? (int)std::round(((double)memInfo.used / (double)memInfo.total) * 100.0) : 0;
            hwThermalStr = ((throttleMask & 0x60ULL) != 0) ? "Active" : "Not Active";
            vrmBrakeStr = ((throttleMask & 0x80ULL) != 0) ? "Active" : "Not Active";
        } else if (warmupTicks >= 3 && (!hasNvmlDll || (NvmlHost::ReadyEvent && WaitForSingleObject(NvmlHost::ReadyEvent, 0) == WAIT_OBJECT_0))) {
            bool gotNvidiaSmi = false;
            if (!hasNvmlDll) {
                gotNvidiaSmi = TryNvidiaSmiFallback(rawGpuTemp, gpuCoreClk, gpuMemClk, rawGpuWatt,
                    vramUsedGB, vramTotalGB, vramPct, gpuLoad, pStateStr, vrmBrakeStr, hwThermalStr);
            }
            if (!gotNvidiaSmi) {
                DxgiPdhGpuHost::EnsureInit();
                DxgiPdhGpuHost::Sample(gpuLoad, vramUsedGB, vramTotalGB, vramPct);
            }
        }

        // 2. CPU load and P/E core clocks (<1ms)
        int instantCpuLoad = MonitorController::GetInstantCpuLoad();
        if (instantCpuLoad > 0 || cpuUtil == 0) {
            cpuUtil = instantCpuLoad;
        }

        double maxP = 0.0, maxE = 0.0;
        std::string peClock = "P: 0.0 GHz";
        if (MonitorController::GetProcessorPowerInfo((DWORD)numThreads, ntCores)) {
            int lim = std::min(numThreads, (int)ntCores.size());
            int minLimitPct = 100;
            bool hasLimitSample = false;
            for (int th = 0; th < lim; th++) {
                double mhz = (double)ntCores[(size_t)th].CurrentMhz;
                if (th < numPThreads) {
                    if (mhz > maxP) maxP = mhz;
                } else {
                    if (mhz > maxE) maxE = mhz;
                }
                if (ntCores[(size_t)th].MaxMhz > 0 && ntCores[(size_t)th].MhzLimit > 0) {
                    int pct = std::min(100, (int)std::round(((double)ntCores[(size_t)th].MhzLimit / (double)ntCores[(size_t)th].MaxMhz) * 100.0));
                    if (!hasLimitSample || pct < minLimitPct) {
                        minLimitPct = pct;
                        hasLimitSample = true;
                    }
                }
            }
            if (maxP > 0.0) cpuClock = (int)std::round(maxP);
            std::string pGhz = FormatFixed1(maxP / 1000.0);
            peClock = (maxE > 0.0) ? ("P: " + pGhz + " GHz | E: " + FormatFixed1(maxE / 1000.0) + " GHz") : ("P: " + pGhz + " GHz");
            if (hasLimitSample) {
                cpuLimit = minLimitPct;
            }
        }

        // 3. Direct EMI RAPL + D3DKMT Shared GPU Memory + EnumPageFilesW
        if (EmiHost::IsReady.load()) {
            double pkgW = 0.0, pp1W = 0.0;
            if (EmiHost::Sample(pkgW, pp1W)) {
                if (pkgW > 0.0) cpuPower = pkgW;
                igpuPower = pp1W;
            }
        } else if (EmiHost::ReadyEvent && WaitForSingleObject(EmiHost::ReadyEvent, 0) == WAIT_OBJECT_0) {
            if (!emiFallbackChecked) {
                emiFallbackChecked = true;
                PdhHost::EnsureFallbackRaplInit();
            }
            double pkgW = 0.0, pp1W = 0.0;
            PdhHost::SampleRaplFallback(pkgW, pp1W);
            if (pkgW > 0.0) cpuPower = pkgW;
            igpuPower = pp1W;
        }

        double shMb = D3dKmtHost::SampleMaxSharedMB();
        if (shMb > 0.0 || igpuSharedMB == 0.0) igpuSharedMB = shMb;

        double pfUsed = 0.0, pfTotal = 0.0, pfPct = 0.0;
        D3dKmtHost::SamplePageFile(pfUsed, pfTotal, pfPct);
        if (pfTotal > 0.0) {
            pageUsedGB = pfUsed;
            totalPageGB = pfTotal;
            pagePct = pfPct;
        }

        // 4. Physical & commit memory (<0.1ms)
        if (GlobalMemoryStatusEx(&memStat)) {
            ramUsedGB = BytesToRoundedGB(memStat.ullTotalPhys - memStat.ullAvailPhys);
            ramPct = (int)memStat.dwMemoryLoad;
            if (memStat.ullTotalPageFile > 0 && commitLimitGB > 0.0) {
                commitUsedGB = BytesToRoundedGB(memStat.ullTotalPageFile - memStat.ullAvailPageFile);
                commitPct = std::round((commitUsedGB / commitLimitGB) * 100.0);
            }
        }

        std::string igpuRamStr;
        if (igpuSharedMB >= 1024.0) {
            AppendFixed1(igpuRamStr, igpuSharedMB / 1024.0);
            igpuRamStr += " GB";
        } else {
            AppendFixed0(igpuRamStr, igpuSharedMB);
            igpuRamStr += " MB";
        }

        if (cpuPower <= 0.0) {
            cpuPower = std::round((15.0 + (35.0 * (cpuUtil / 100.0))) * 10.0) / 10.0;
        }

        // 5. Lumped-Parameter Continuous Thermal Observer
        double pTotal = cpuPower + rawGpuWatt;
        double rConv = 0.22 + (0.58 / (1.0 + std::pow(pTotal / 46.0, 1.4)));
        double sinkConv = 24.0 + (pTotal * rConv);
        double sinkGpu = (rawGpuTemp >= 28.0) ? std::max(24.0, rawGpuTemp - (rawGpuWatt * 0.14) + (cpuPower * 0.06)) : sinkConv;
        double sinkTarget = (rawGpuTemp >= 28.0) ? sinkGpu : sinkConv;

        sinkTemp = isFirstTick ? sinkTarget : (sinkTemp + 0.080 * (sinkTarget - sinkTemp));

        double boostFactor = std::max(0.0, std::min(1.0, (maxP - 3200.0) / 1500.0));
        double utilFactor = 1.0 - std::max(0.0, std::min(1.0, cpuUtil / 100.0));
        double rDie = 0.32 + (0.14 * boostFactor * utilFactor);

        double cpuTarget = sinkTemp + (cpuPower * rDie);
        if (cpuLimit < 100 && cpuPower > 35.0) {
            double prochotFloor = 98.0 + std::min(2.0, (100.0 - cpuLimit) * 0.1);
            if (cpuTarget < prochotFloor) cpuTarget = prochotFloor;
        }

        double dP = isFirstTick ? 0.0 : (cpuPower - prevCpuP);
        prevCpuP = cpuPower;
        double alphaCool = (dP < -5.0) ? std::max(0.12, 0.33 + (dP * 0.012)) : 0.33;

        if (isFirstTick) {
            cpuEstTemp = cpuTarget;
            isFirstTick = false;
        } else {
            double alphaDie = (cpuTarget > cpuEstTemp) ? 0.86 : alphaCool;
            cpuEstTemp += alphaDie * (cpuTarget - cpuEstTemp);
        }

        cpuEstTemp = std::max(std::max(24.0, sinkTemp), std::min(101.0, cpuEstTemp));
        int cpuTempInt = (int)std::round(cpuEstTemp);

        SYSTEMTIME st{};
        GetLocalTime(&st);
        char tsBuf[16];
        std::snprintf(tsBuf, sizeof(tsBuf), "%02u:%02u:%02u", st.wHour, st.wMinute, st.wSecond);

        std::string payload = MonitorController::BuildTelemetryJson(
            tsBuf,
            cpuClock,
            cpuUtil,
            peClock,
            cpuPower,
            cpuTempInt,
            igpuPower,
            igpuRamStr,
            cpuLimit,
            ramUsedGB, totalRamGB, ramPct,
            pageUsedGB, totalPageGB, (int)pagePct,
            commitUsedGB, commitLimitGB, (int)commitPct,
            (int)rawGpuTemp,
            gpuCoreClk,
            gpuMemClk,
            std::round(rawGpuWatt * 10.0) / 10.0,
            vramUsedGB, vramTotalGB, vramPct,
            gpuLoad,
            pStateStr,
            vrmBrakeStr,
            hwThermalStr
        );

        if (!SendNativeStdoutJson(payload)) {
            MonitorController::IsRunning.store(false);
            break;
        }

        warmupTicks++;

        bool instantLoad =
            (gpuLoad >= TelemetryConfig::GAMING_GPU_LOAD_PCT) ||
            (rawGpuWatt >= TelemetryConfig::GAMING_GPU_WATTS) ||
            (cpuPower >= TelemetryConfig::GAMING_CPU_WATTS);
        bool instantIdle =
            (gpuLoad <= TelemetryConfig::IDLE_GPU_LOAD_PCT) &&
            (rawGpuWatt <= TelemetryConfig::IDLE_GPU_WATTS) &&
            (cpuPower <= TelemetryConfig::IDLE_CPU_WATTS);

        if (instantLoad) {
            loadStreak++;
            idleStreak = 0;
            if (loadStreak >= TelemetryConfig::GAMING_LOAD_STREAK_MIN) isGamingLoad = true;
        } else if (instantIdle) {
            idleStreak++;
            loadStreak = 0;
            if (idleStreak >= TelemetryConfig::IDLE_STREAK_MIN) isGamingLoad = false;
        } else {
            loadStreak = 0;
            idleStreak = 0;
        }

        DWORD sleepInterval = (!MonitorController::HasProbed.load())
            ? TelemetryConfig::POLL_INTERVAL_IDLE_MS
            : (isGamingLoad ? TelemetryConfig::POLL_INTERVAL_GAMING_MS : TelemetryConfig::POLL_INTERVAL_IDLE_MS);
        WaitForSingleObject(MonitorController::WakeSignal, sleepInterval);
    }

    MonitorController::IsRunning.store(false);
    if (d3dInitThread.joinable()) d3dInitThread.join();
    MonitorController::JoinWorkerThreads();
    {
        std::lock_guard<std::mutex> lock(MonitorController::SyncMutex);
        MonitorController::ReleaseBoundMonitorsLocked();
    }
    EmiHost::Shutdown();
    D3dKmtHost::Shutdown();
    DxgiPdhGpuHost::Shutdown();
    PdhHost::Shutdown();
    NvmlHost::WaitShutdown();
    if (hParent) CloseHandle(hParent);
    if (MonitorController::WakeSignal) CloseHandle(MonitorController::WakeSignal);
    if (MonitorController::ProbeReadyEvent) CloseHandle(MonitorController::ProbeReadyEvent);
    if (NvmlHost::ReadyEvent) CloseHandle(NvmlHost::ReadyEvent);
    if (EmiHost::ReadyEvent) CloseHandle(EmiHost::ReadyEvent);
    return 0;
}
