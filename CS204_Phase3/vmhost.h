// Glue between the CPU models and the virtual memory manager: command-line options, loading .mc
// programs into process images, and writing the report files the GUI reads.
#ifndef VMHOST_H
#define VMHOST_H

#include <string>
#include <vector>

#include "vmm.h"

struct VmOptions {
    bool enabled = false;
    vmm::Config cfg;
    uint64_t maxCycles = 20000000;
    std::string refsIn;       // reference string for the Optimal policy (otherwise a pre-run records it)
    std::string refsOut;      // write the recorded reference string here
    bool traceToStdout = false;
};

struct ProgramImage {
    std::string name;
    std::vector<uint8_t> code;   // byte image starting at address 0
    std::vector<uint8_t> data;   // byte image starting at DATA_BASE
};

// If argv[i] is a --vm option, consume it (and its value, advancing i) and return true.
bool parseVmOption(int argc, char **argv, int &i, VmOptions &o, std::string &err);
bool loadProgramImage(const std::string &path, ProgramImage &out, std::string &err);
// Create the process and its standard address space; returns pid or -1.
int spawnProcess(vmm::VMM &vm, const ProgramImage &img, std::string &err);
// Write vm_stats.out, vm_pagetable.txt, vm_frames.txt, vm_tlb.txt, vm_trace.log, vm_console.log and the
// register / memory dumps (register.mem, D_Memory.mem, stack_mem.mem for the primary process plus
// *_p<pid> files for every process). liveRegs/livePid describe the process currently on the CPU.
void writeVmReports(vmm::VMM &vm, const uint32_t *liveRegs, int livePid, int primaryPid);

#endif
