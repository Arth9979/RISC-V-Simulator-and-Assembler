// Minimal streaming JSON writer: the caller emits keys and values in order; commas are handled here.
#pragma once

#include <cstdint>
#include <cstdio>
#include <sstream>
#include <string>
#include <vector>

namespace rv {

class Json {
public:
    Json &beginObject() { sep(); os_ << '{'; first_.push_back(true); return *this; }
    Json &endObject() { os_ << '}'; first_.pop_back(); return *this; }
    Json &beginArray() { sep(); os_ << '['; first_.push_back(true); return *this; }
    Json &endArray() { os_ << ']'; first_.pop_back(); return *this; }
    Json &key(const char *k) { sep(); str(k); os_ << ':'; afterKey_ = true; return *this; }
    Json &value(const std::string &s) { sep(); str(s); return *this; }
    Json &value(const char *s) { return value(std::string(s)); }
    Json &value(bool b) { sep(); os_ << (b ? "true" : "false"); return *this; }
    Json &value(uint64_t v) { sep(); os_ << v; return *this; }
    Json &value(uint32_t v) { return value(static_cast<uint64_t>(v)); }
    Json &value(int v) { sep(); os_ << v; return *this; }
    Json &value(int64_t v) { sep(); os_ << v; return *this; }
    Json &value(double v) { sep(); char b[32]; std::snprintf(b, sizeof b, "%.4f", v); os_ << b; return *this; }
    Json &raw(const std::string &json) { sep(); os_ << json; return *this; }   // an already-encoded value
    template <class T> Json &field(const char *k, const T &v) { key(k); return value(v); }
    std::string str() const { return os_.str(); }

private:
    std::ostringstream os_;
    std::vector<bool> first_;
    bool afterKey_ = false;

    void sep() {
        if (afterKey_) { afterKey_ = false; return; }
        if (!first_.empty()) {
            if (!first_.back()) os_ << ',';
            first_.back() = false;
        }
    }
    void str(const std::string &s) {
        os_ << '"';
        for (unsigned char c : s) {
            switch (c) {
                case '"': os_ << "\\\""; break;
                case '\\': os_ << "\\\\"; break;
                case '\n': os_ << "\\n"; break;
                case '\r': os_ << "\\r"; break;
                case '\t': os_ << "\\t"; break;
                default:
                    if (c < 0x20 || c >= 0x80) { char b[8]; std::snprintf(b, sizeof b, "\\u%04x", c); os_ << b; }
                    else os_ << c;
            }
        }
        os_ << '"';
    }
};

}  // namespace rv
