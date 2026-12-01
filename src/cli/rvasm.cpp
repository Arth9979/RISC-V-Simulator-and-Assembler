// rvasm: assemble RV32IM source into a .mc file.
//   rvasm input.asm [output.mc]      (default output: input with .mc extension)
#include <fstream>
#include <iostream>
#include <sstream>

#include "../assembler.hpp"

int main(int argc, char **argv) {
    if (argc < 2 || argc > 3) {
        std::cerr << "usage: rvasm input.asm [output.mc]\n";
        return 2;
    }
    std::string in = argv[1];
    std::string out = argc == 3 ? argv[2] : in.substr(0, in.find_last_of('.')) + ".mc";
    std::ifstream f(in, std::ios::binary);
    if (!f) {
        std::cerr << "rvasm: cannot open " << in << "\n";
        return 1;
    }
    std::stringstream ss;
    ss << f.rdbuf();
    rv::AssembleResult r = rv::assemble(ss.str(), in);
    if (!r.ok()) {
        std::cerr << rv::formatDiagnostics(r.errors, in);
        return 1;
    }
    r.program.name = in;
    std::ofstream o(out, std::ios::binary);
    if (!o) {
        std::cerr << "rvasm: cannot write " << out << "\n";
        return 1;
    }
    rv::writeMc(r.program, o);
    std::cout << in << ": " << r.program.text.size() << " instructions, " << r.program.data.size()
              << " data bytes -> " << out << "\n";
    return 0;
}
