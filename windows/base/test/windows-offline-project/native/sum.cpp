#include "sum.h"
#include <fstream>
#include <iostream>

#ifdef FAIL_CPP
#error Intentional offline verification build failure
#endif

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    std::ifstream input(argv[1], std::ios::binary);
    if (!input) return 3;
    std::cout << byte_sum(input) << '\n';
    return input.bad() ? 4 : 0;
}
