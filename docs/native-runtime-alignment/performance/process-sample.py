"""Process-tree CPU, RSS and physical I/O from macOS libproc or Linux procfs."""
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import time

roots = json.loads(sys.argv[1])
darwin = sys.platform == "darwin"
if darwin:
    libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    libproc.proc_pid_rusage.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_void_p)
    libproc.proc_pid_rusage.restype = ctypes.c_int

def measure(pid, rss):
    if darwin:
        # rusage_info_v2 has a 16-byte UUID followed by 18 uint64_t fields.
        values = (ctypes.c_uint64 * 20)()
        if libproc.proc_pid_rusage(pid, 2, ctypes.byref(values)) != 0:
            return None
        return [rss * 1024, (values[2] + values[3]) / 1e9, int(values[18]), int(values[19]), int(values[9])]
    try:
        proc = Path("/proc") / str(pid)
        fields = (proc / "stat").read_text().rsplit(")", 1)[1].split()
        io = dict(line.split(": ", 1) for line in (proc / "io").read_text().splitlines())
        return [rss * 1024, (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK"),
                int(io["read_bytes"]), int(io["write_bytes"])]
    except (OSError, ValueError, KeyError, IndexError):
        return None

processes = {}
for line in subprocess.check_output(["ps", "-axo", "pid=,ppid=,rss="], text=True).splitlines():
    pid, parent, rss = map(int, line.split())
    processes[pid] = (parent, rss)

result = {}
process_roots = {}
for pid, (parent, rss) in processes.items():
    ancestor = pid
    while ancestor in processes and ancestor > 1:
        if str(ancestor) in roots:
            sample = measure(pid, rss)
            if sample:
                result.setdefault(roots[str(ancestor)], {})[pid] = sample
                process_roots[pid] = ancestor
            break
        ancestor = processes[ancestor][0]

print(json.dumps({"time": int(time.time() * 1000), "loadAverage": os.getloadavg(), "services": result, "parent": {pid: processes[pid][0] for pid in process_roots},
                  "roots": process_roots}))
