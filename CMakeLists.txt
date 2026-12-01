cmake_minimum_required(VERSION 3.16)
project(riscv_sim LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release)
endif()

if(MSVC)
    add_compile_options(/W4)
else()
    add_compile_options(-Wall -Wextra -Wpedantic)
endif()

# On MinGW, link the C++ runtime statically: an older libstdc++-6.dll earlier on PATH otherwise
# gets loaded instead of the matching one and the programs crash at startup.
if(MINGW)
    add_link_options(-static)
endif()

# The core is a library with no global state and no file or console I/O, so the command-line
# tools, the tests and a future WebAssembly build all use the same code.
add_library(rvcore STATIC
    src/isa.cpp
    src/program.cpp
    src/assembler.cpp
    src/vmm.cpp
    src/machine.cpp
    src/report.cpp
)
target_include_directories(rvcore PUBLIC src)

add_executable(rvasm src/cli/rvasm.cpp)
target_link_libraries(rvasm PRIVATE rvcore)

add_executable(rvsim src/cli/rvsim.cpp)
target_link_libraries(rvsim PRIVATE rvcore)

# CPU-free virtual memory tool: synthetic workloads, policy comparison, self-test
add_executable(vmsim src/tools/vmsim.cpp)
target_link_libraries(vmsim PRIVATE rvcore)
