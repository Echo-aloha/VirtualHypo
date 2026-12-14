#pragma once
#include <istream>

inline unsigned byte_sum(std::istream& input) {
    unsigned result = 0;
    for (char value; input.get(value);) {
        result += static_cast<unsigned char>(value);
    }
    return result;
}
