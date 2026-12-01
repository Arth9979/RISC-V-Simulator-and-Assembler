"""Visual views of the virtual memory manager for the simulator GUI.

The simulator (with --vm-log) writes `vm_timeline.txt`, a structured record of everything the memory manager did.
This module replays that record, so the GUI can show the machine at any moment of the run:

    Timeline      parses vm_timeline.txt and rebuilds the state (frames, TLB, counters) at any record
    FrameGrid     physical memory as a grid of frames
    TlbView       the TLB entries
    AddressSpace  the virtual pages of one process (code / data / heap / stack)
    TimelineStrip a clickable bar showing where the faults, switches and exits are
    ChartWidget   page-access pattern, cumulative faults and frames-per-process charts
    VmDashboard   everything above plus the playback controls
    GuideDialog   the "how to read this" help

Nothing here depends on GUI.py; GUI.py calls configure() with its theme.
"""
import bisect
import os
import re

from PyQt5.QtCore import Qt, QRectF, QPointF, QTimer, pyqtSignal, QEvent
from PyQt5.QtGui import QColor, QFont, QPainter, QPen, QBrush, QPixmap, QFontMetrics, QPainterPath
from PyQt5.QtWidgets import (QWidget, QVBoxLayout, QHBoxLayout, QLabel, QPushButton, QComboBox, QCheckBox, QSplitter,
                             QScrollArea, QTextBrowser, QFrame, QDialog, QListWidget, QToolTip, QSizePolicy, QTabWidget)

THEME = dict(bg="#12151a", panel="#191d24", raised="#222733", border="#2f3644", text="#e6e9ef", muted="#8f99ab",
             accent="#4c8dff", warn="#e0a43a", bad="#e0645c", good="#2fb47c", highlight="#33407a")
UI_FONT = "Sans Serif"
MONO_FONT = "Monospace"

# one colour per process; the same colour is used in every view
PID_COLORS = ["#4c8dff", "#2fb47c", "#e0a43a", "#a46be6", "#e0645c", "#3ec7d6", "#d46bb0", "#9bc43a"]


def configure(theme=None, ui_font=None, mono_font=None):
    global UI_FONT, MONO_FONT
    if theme:
        THEME.update(theme)
    if ui_font:
        UI_FONT = ui_font
    if mono_font:
        MONO_FONT = mono_font


def pid_color(pid):
    return QColor(PID_COLORS[(pid - 1) % len(PID_COLORS)]) if pid and pid > 0 else QColor(THEME["muted"])


def _font(size, bold=False, mono=False):
    f = QFont(MONO_FONT if mono else UI_FONT)
    f.setPointSizeF(size)
    f.setBold(bold)
    return f


def _tint(color, alpha):
    c = QColor(color)
    c.setAlpha(alpha)
    return c


ACCESS_WORD = {"R": "read", "W": "write", "F": "instruction fetch"}


# ============================================================================================ the model
class State:
    """Machine state after some record of the timeline."""

    def __init__(self, nframes, ntlb):
        self.frames = [None] * nframes           # None | [pid, vpn, dirty, accessed]
        self.tlb = [None] * ntlb                 # None | (pid, vpn, frame)
        self.seen = set()                        # (pid, vpn) pages that have been in memory at some time
        self.cur_pid = 0
        self.exited = set()
        self.accesses = self.faults = self.fatal = self.evictions = self.writebacks = 0
        self.tlb_hits = self.tlb_misses = self.switches = 0
        self.last = None                         # the record just applied
        self.hl_frames = {}                      # frame -> 'load' | 'access' | 'write'
        self.hl_tlb = {}                         # slot -> 'fill' | 'hit' | 'drop'

    def copy(self):
        s = State(0, 0)
        s.frames = [list(f) if f else None for f in self.frames]
        s.tlb = list(self.tlb)
        s.seen = set(self.seen)
        s.cur_pid = self.cur_pid
        s.exited = set(self.exited)
        for k in ("accesses", "faults", "fatal", "evictions", "writebacks", "tlb_hits", "tlb_misses", "switches"):
            setattr(s, k, getattr(self, k))
        s.last = self.last
        s.hl_frames = dict(self.hl_frames)
        s.hl_tlb = dict(self.hl_tlb)
        return s

    def resident(self, pid, vpn):
        for i, f in enumerate(self.frames):
            if f and f[0] == pid and f[1] == vpn:
                return i
        return -1

    def used_frames(self):
        return sum(1 for f in self.frames if f)

    def apply(self, r):
        self.last = r
        self.hl_frames = {}
        self.hl_tlb = {}
        k = r[0]
        if k == "A":
            _, t, pid, vpn, typ, tlb, frame, count = r
            self.cur_pid = pid
            self.accesses += count
            if 0 <= frame < len(self.frames):
                f = self.frames[frame]
                if f is None:                     # cannot happen with a complete timeline; stay robust
                    f = self.frames[frame] = [pid, vpn, 0, 1]
                f[3] = 1
                if typ == "W":
                    f[2] = 1
                self.hl_frames[frame] = "write" if typ == "W" else "access"
            if tlb == "H":
                self.tlb_hits += count
                for i, e in enumerate(self.tlb):
                    if e and e[0] == pid and e[1] == vpn:
                        self.hl_tlb[i] = "hit"
            elif tlb == "M":
                self.tlb_misses += count
        elif k == "L":
            _, t, pid, vpn, frame, typ, vpid, vvpn, vdirty, cycles, zero = r
            self.cur_pid = pid
            self.faults += 1
            if vpid >= 0:
                self.evictions += 1
                if vdirty:
                    self.writebacks += 1
            if 0 <= frame < len(self.frames):
                self.frames[frame] = [pid, vpn, 0, 0]
                self.hl_frames[frame] = "load"
            self.seen.add((pid, vpn))
        elif k == "R":
            _, t, pid, vpn, frame = r
            if 0 <= frame < len(self.frames):
                self.frames[frame] = None
        elif k == "S":
            self.cur_pid = r[3]
            self.switches += 1
        elif k == "T":
            _, t, slot, pid, vpn, frame = r
            if 0 <= slot < len(self.tlb):
                self.tlb[slot] = (pid, vpn, frame)
                self.hl_tlb[slot] = "fill"
        elif k == "I":
            slot = r[2]
            if 0 <= slot < len(self.tlb):
                self.tlb[slot] = None
                self.hl_tlb[slot] = "drop"
        elif k == "X":
            self.exited.add(r[2])
        elif k == "E":
            self.fatal += 1
            self.faults += 1

    def summary(self):
        total = len(self.frames)
        return {
            "faults": self.faults,
            "accesses": self.accesses,
            "fault_rate": (100.0 * self.faults / self.accesses) if self.accesses else 0.0,
            "tlb_rate": (100.0 * self.tlb_hits / (self.tlb_hits + self.tlb_misses)) if (self.tlb_hits + self.tlb_misses) else None,
            "evictions": self.evictions,
            "writebacks": self.writebacks,
            "memory": (100.0 * self.used_frames() / total) if total else 0.0,
            "used": self.used_frames(),
            "frames": total,
        }


class Timeline:
    """vm_timeline.txt parsed, with checkpoints so any position can be reached quickly."""

    CHECK = 400

    def __init__(self, records, config, truncated):
        self.records = records
        self.config = config
        self.truncated = truncated
        self.nframes = int(config.get("frames", 0))
        self.ntlb = int(config.get("tlb", 0))
        self.page_size = int(config.get("pageSize", 256))
        self.shift = self.page_size.bit_length() - 1
        self.acc_end = []
        total = 0
        for r in records:
            if r[0] == "A":
                total += r[7]
            self.acc_end.append(total)
        self.total_accesses = total
        self.event_idx = [i for i, r in enumerate(records) if r[0] != "A"]
        self.fault_idx = [i for i, r in enumerate(records) if r[0] in ("L", "E")]
        self.times = [r[1] for r in records]
        self._checks = {}
        s = State(self.nframes, self.ntlb)
        self._checks[-1] = s.copy()
        for i, r in enumerate(records):
            s.apply(r)
            if (i + 1) % self.CHECK == 0:
                self._checks[i] = s.copy()
        self.final = s
        self.pids = sorted({r[2] for r in records if r[0] in ("A", "L", "X", "E", "B")} | {r[3] for r in records if r[0] == "S"})

    @classmethod
    def from_file(cls, path):
        if not os.path.exists(path):
            return None
        config, truncated, records = {}, False, []
        try:
            with open(path) as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    if line.startswith("#"):
                        if line.startswith("# config"):
                            for kv in line.split()[2:]:
                                k, _, v = kv.partition("=")
                                config[k] = v
                        elif line.startswith("# truncated"):
                            truncated = line.split()[-1] == "1"
                        continue
                    p = line.split()
                    k = p[0]
                    if k == "A":
                        records.append(("A", int(p[1]), int(p[2]), int(p[3]), p[4], p[5], int(p[6]), int(p[7])))
                    elif k == "L":
                        records.append(("L", int(p[1]), int(p[2]), int(p[3]), int(p[4]), p[5], int(p[6]), int(p[7]),
                                        int(p[8]), int(p[9]), int(p[10])))
                    elif k == "R":
                        records.append(("R", int(p[1]), int(p[2]), int(p[3]), int(p[4])))
                    elif k == "S":
                        records.append(("S", int(p[1]), int(p[2]), int(p[3])))
                    elif k == "T":
                        records.append(("T", int(p[1]), int(p[2]), int(p[3]), int(p[4]), int(p[5])))
                    elif k == "I":
                        records.append(("I", int(p[1]), int(p[2])))
                    elif k == "X":
                        records.append(("X", int(p[1]), int(p[2]), " ".join(p[3:])))
                    elif k == "B":
                        records.append(("B", int(p[1]), int(p[2]), int(p[3]), int(p[4]), int(p[5])))
                    elif k == "E":
                        records.append(("E", int(p[1]), int(p[2]), p[3], p[4], " ".join(p[5:])))
            return cls(records, config, truncated)
        except (ValueError, IndexError, OSError):
            return None

    def __len__(self):
        return len(self.records)

    def state_at(self, index):
        """State after applying records[0..index]; index -1 is the empty machine."""
        index = max(-1, min(index, len(self.records) - 1))
        base = max((k for k in self._checks if k <= index), default=-1)
        s = self._checks[base].copy()
        for i in range(base + 1, index + 1):
            s.apply(self.records[i])
        return s

    def index_for_access(self, acc):
        return min(bisect.bisect_left(self.acc_end, acc), len(self.records) - 1)

    def index_for_time(self, t):
        """The kernel event (fault, exit, ...) logged at time t, else the first record at or after t."""
        i = bisect.bisect_left(self.times, t)
        j = i
        while j < len(self.records) and self.times[j] == t:
            if self.records[j][0] in ("L", "E", "X", "B"):
                return j
            j += 1
        return min(i, len(self.records) - 1)

    def next_event(self, i):
        j = bisect.bisect_right(self.event_idx, i)
        return self.event_idx[j] if j < len(self.event_idx) else len(self.records) - 1

    def prev_event(self, i):
        j = bisect.bisect_left(self.event_idx, i) - 1
        return self.event_idx[j] if j >= 0 else -1

    def next_fault(self, i):
        j = bisect.bisect_right(self.fault_idx, i)
        return self.fault_idx[j] if j < len(self.fault_idx) else len(self.records) - 1

    def prev_fault(self, i):
        j = bisect.bisect_left(self.fault_idx, i) - 1
        return self.fault_idx[j] if j >= 0 else -1


# ============================================================================================ small helpers
def _hex(v):
    return "0x%x" % v


class Describer:
    """Plain-English description of a timeline record."""

    def __init__(self, timeline, names, region_of):
        self.tl = timeline
        self.names = names
        self.region_of = region_of

    def proc(self, pid):
        n = self.names.get(pid, "")
        return "P%d%s" % (pid, " (%s)" % n if n else "")

    def page(self, pid, vpn):
        reg = self.region_of(pid, vpn)
        return "%s page %s%s" % (reg, _hex(vpn), "" if not reg else "")

    def text(self, r, short=False):
        k = r[0]
        if k == "A":
            _, t, pid, vpn, typ, tlb, frame, count = r
            what = ACCESS_WORD[typ]
            tl = {"H": "TLB hit", "M": "TLB miss: page-table walk, translation cached", "N": "no TLB"}[tlb]
            times = " x%d" % count if count > 1 else ""
            return "%s %s%s of %s (vpn %s) in frame %d. %s." % (self.proc(pid), what, times, self.region_of(pid, vpn) or "page",
                                                              _hex(vpn), frame, tl)
        if k == "L":
            _, t, pid, vpn, frame, typ, vpid, vvpn, vdirty, cycles, zero = r
            s = "%s tried to %s %s (vpn %s), which is not in memory. " % (
                self.proc(pid), ACCESS_WORD[typ], self.region_of(pid, vpn) or "a page", _hex(vpn))
            if vpid >= 0:
                s += "No free frame, so the kernel evicted %s %s (vpn %s) from frame %d%s and " % (
                    self.proc(vpid), self.region_of(vpid, vvpn) or "page", _hex(vvpn), frame,
                    " (dirty: written back to the backing store)" if vdirty else " (clean: simply dropped)")
            else:
                s += "A free frame (%d) was available and " % frame
            s += "loaded the page into frame %d %s. Cost: %d cycles. The instruction then restarts." % (
                frame, "(zero-filled)" if zero else "(read from the backing store)", cycles)
            return s
        if k == "R":
            return "Frame %d released: %s page %s is no longer in memory." % (r[4], self.proc(r[2]), _hex(r[3]))
        if k == "S":
            return "The CPU moves from %s to %s." % (self.proc(r[2]), self.proc(r[3]))
        if k == "T":
            return "TLB slot %d filled: %s vpn %s -> frame %d." % (r[2], self.proc(r[3]), _hex(r[4]), r[5])
        if k == "I":
            return "TLB slot %d invalidated." % r[2]
        if k == "X":
            return "%s terminated: %s. Its frames are released." % (self.proc(r[2]), r[3])
        if k == "B":
            return "%s called sbrk(%d): heap break 0x%x -> 0x%x." % (self.proc(r[2]), r[3], r[4], r[5])
        if k == "E":
            return "%s: %s at %s (%s). The process is killed." % (self.proc(r[2]), ACCESS_WORD[r[3]], r[4], r[5])
        return ""

    def tag(self, r):
        return {"A": "access", "L": "page fault", "R": "release", "S": "switch", "T": "TLB fill", "I": "TLB drop",
                "X": "exit", "B": "sbrk", "E": "fatal"}[r[0]]


# ============================================================================================ frame grid
class FrameGrid(QWidget):
    """Physical memory: one tile per frame."""
    TILE_W, TILE_H, GAP = 118, 64, 8

    def __init__(self):
        super().__init__()
        self.state = None
        self.nframes = 0
        self.region_of = lambda pid, vpn: ""
        self.setMouseTracking(True)
        self.setMinimumHeight(self.TILE_H + 2 * self.GAP)

    def set_data(self, nframes, region_of):
        self.nframes = nframes
        self.region_of = region_of
        self._relayout()
        self.update()

    def set_state(self, state):
        self.state = state
        self.update()

    def _cols(self):
        return max(1, (self.width() - self.GAP) // (self.TILE_W + self.GAP))

    def _relayout(self):
        rows = (self.nframes + self._cols() - 1) // self._cols()
        h = max(1, rows) * (self.TILE_H + self.GAP) + self.GAP
        if self.minimumHeight() != h:
            self.setMinimumHeight(h)

    def resizeEvent(self, e):
        self._relayout()
        super().resizeEvent(e)

    def _rect(self, i):
        c = self._cols()
        return QRectF(self.GAP + (i % c) * (self.TILE_W + self.GAP), self.GAP + (i // c) * (self.TILE_H + self.GAP),
                      self.TILE_W, self.TILE_H)

    def _hit(self, pos):
        for i in range(self.nframes):
            if self._rect(i).contains(QPointF(pos)):
                return i
        return -1

    def event(self, e):
        if e.type() == QEvent.ToolTip:
            i = self._hit(e.pos())
            if i >= 0 and self.state:
                f = self.state.frames[i]
                if f:
                    QToolTip.showText(e.globalPos(), "Frame %d\nProcess %d, page %s (%s)\n%s%s" % (
                        i, f[0], _hex(f[1]), self.region_of(f[0], f[1]) or "?", "dirty (changed since loaded)" if f[2] else "clean",
                        "\naccessed since loaded" if f[3] else ""), self)
                else:
                    QToolTip.showText(e.globalPos(), "Frame %d is free" % i, self)
            else:
                QToolTip.hideText()
            return True
        return super().event(e)

    def paintEvent(self, _):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.fillRect(self.rect(), QColor(THEME["panel"]))
        if not self.nframes:
            p.setPen(QColor(THEME["muted"]))
            p.setFont(_font(10))
            p.drawText(self.rect(), Qt.AlignCenter, "Run with virtual memory enabled to see physical memory")
            return
        for i in range(self.nframes):
            r = self._rect(i)
            f = self.state.frames[i] if self.state and i < len(self.state.frames) else None
            hl = self.state.hl_frames.get(i) if self.state else None
            path = QPainterPath()
            path.addRoundedRect(r, 7, 7)
            if not f:
                p.setPen(QPen(QColor(THEME["border"]), 1, Qt.DashLine))
                p.setBrush(QColor(THEME["bg"]))
                p.drawPath(path)
                p.setPen(QColor(THEME["muted"]))
                p.setFont(_font(8.5, mono=True))
                p.drawText(r.adjusted(10, 6, -8, 0), Qt.AlignLeft | Qt.AlignTop, "F%d" % i)
                p.setFont(_font(9.5))
                p.drawText(r, Qt.AlignCenter, "free")
                continue
            col = pid_color(f[0])
            p.setPen(Qt.NoPen)
            p.setBrush(_tint(col, 52))
            p.drawPath(path)
            p.save()
            p.setClipPath(path)
            p.setBrush(col)
            p.drawRect(QRectF(r.left(), r.top(), 6, r.height()))
            p.restore()
            border = QPen(_tint(col, 140), 1)
            if hl == "load":
                border = QPen(QColor("#ffffff"), 2.4)
            elif hl in ("access", "write"):
                border = QPen(QColor(col).lighter(150), 2)
            p.setPen(border)
            p.setBrush(Qt.NoBrush)
            p.drawPath(path)
            p.setPen(QColor(THEME["muted"]))
            p.setFont(_font(8.5, mono=True))
            p.drawText(r.adjusted(14, 6, -8, 0), Qt.AlignLeft | Qt.AlignTop, "F%d" % i)
            p.setPen(QColor(THEME["text"]))
            p.setFont(_font(10.5, bold=True, mono=True))
            vpn_text = _hex(f[1])
            p.drawText(r.adjusted(14, 20, -6, 0), Qt.AlignLeft | Qt.AlignTop, "P%d %s" % (f[0], vpn_text))
            p.setFont(_font(8.5))
            p.setPen(QColor(THEME["muted"]))
            reg = self.region_of(f[0], f[1])
            p.drawText(r.adjusted(14, 42, -6, 0), Qt.AlignLeft | Qt.AlignTop, reg or "")
            # badges
            x = r.right() - 8
            if f[2]:
                x -= 16
                p.setPen(Qt.NoPen)
                p.setBrush(QColor(THEME["warn"]))
                p.drawRoundedRect(QRectF(x, r.top() + 6, 16, 14), 4, 4)
                p.setPen(QColor("#10131a"))
                p.setFont(_font(8, bold=True))
                p.drawText(QRectF(x, r.top() + 6, 16, 14), Qt.AlignCenter, "D")
            if f[3]:
                x -= 12
                p.setPen(Qt.NoPen)
                p.setBrush(QColor(THEME["good"]))
                p.drawEllipse(QPointF(x + 5, r.top() + 13), 3.2, 3.2)
            if hl == "load":
                p.setPen(QColor("#ffffff"))
                p.setFont(_font(8, bold=True))
                p.drawText(r.adjusted(0, 0, -8, -6), Qt.AlignRight | Qt.AlignBottom, "NEW")


# ============================================================================================ TLB
class TlbView(QWidget):
    ROW = 28

    def __init__(self):
        super().__init__()
        self.state = None
        self.n = 0

    def set_data(self, n):
        self.n = n
        self.setMinimumHeight(max(1, n) * self.ROW + 12)
        self.update()

    def set_state(self, state):
        self.state = state
        self.update()

    def paintEvent(self, _):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.fillRect(self.rect(), QColor(THEME["panel"]))
        if self.n == 0:
            p.setPen(QColor(THEME["muted"]))
            p.setFont(_font(10))
            p.drawText(self.rect(), Qt.AlignCenter, "TLB disabled (--vm-tlb 0) or no run yet")
            return
        p.setFont(_font(10, mono=True))
        for i in range(self.n):
            r = QRectF(6, 6 + i * self.ROW, self.width() - 12, self.ROW - 4)
            e = self.state.tlb[i] if self.state and i < len(self.state.tlb) else None
            hl = self.state.hl_tlb.get(i) if self.state else None
            path = QPainterPath()
            path.addRoundedRect(r, 5, 5)
            p.setPen(Qt.NoPen)
            if hl == "fill":
                p.setBrush(_tint(QColor(THEME["accent"]), 90))
            elif hl == "hit":
                p.setBrush(_tint(QColor(THEME["good"]), 80))
            elif hl == "drop":
                p.setBrush(_tint(QColor(THEME["bad"]), 70))
            else:
                p.setBrush(QColor(THEME["raised"]) if e else QColor(THEME["bg"]))
            p.drawPath(path)
            p.setPen(QColor(THEME["muted"]))
            p.drawText(r.adjusted(10, 0, 0, 0), Qt.AlignLeft | Qt.AlignVCenter, "%d" % i)
            if e:
                p.setPen(Qt.NoPen)
                p.setBrush(pid_color(e[0]))
                p.drawRoundedRect(QRectF(r.left() + 34, r.top() + 6, 8, r.height() - 12), 3, 3)
                p.setPen(QColor(THEME["text"]))
                p.drawText(r.adjusted(52, 0, 0, 0), Qt.AlignLeft | Qt.AlignVCenter,
                           "P%d  %-10s  →  F%d" % (e[0], _hex(e[1]), e[2]))
                if hl:
                    p.setPen(QColor(THEME["muted"]))
                    p.setFont(_font(8.5))
                    p.drawText(r.adjusted(0, 0, -8, 0), Qt.AlignRight | Qt.AlignVCenter,
                               {"fill": "just filled", "hit": "hit"}.get(hl, ""))
                    p.setFont(_font(10, mono=True))
            else:
                p.setPen(QColor(THEME["muted"]))
                p.drawText(r.adjusted(52, 0, 0, 0), Qt.AlignLeft | Qt.AlignVCenter,
                           "invalidated" if hl == "drop" else "empty")


# ============================================================================================ address space
class AddressSpace(QWidget):
    """The virtual pages of one process, grouped by region."""
    GAP = 3
    HEAD = 24

    def __init__(self):
        super().__init__()
        self.regions = {}        # pid -> [(name, [(vpn, vaddr)])]
        self.pid = 0
        self.state = None
        self.page_size = 256
        self.setMouseTracking(True)
        self._layout = []
        self.setMinimumHeight(80)

    def set_data(self, regions, page_size):
        self.regions = regions
        self.page_size = page_size
        self._relayout()
        self.update()

    def set_pid(self, pid):
        self.pid = pid
        self._relayout()
        self.update()

    def set_state(self, state):
        self.state = state
        self.update()

    def _cell(self):
        total = sum(len(pages) for _, pages in self.regions.get(self.pid, []))
        return 34 if total <= 40 else (22 if total <= 160 else 15)

    def _relayout(self):
        """Compute the rectangle of each region header and page cell."""
        self._layout = []
        cell = self._cell()
        cols = max(1, (self.width() - 20) // (cell + self.GAP))
        y = 8
        for name, pages in self.regions.get(self.pid, []):
            head = QRectF(10, y, self.width() - 20, self.HEAD)
            y += self.HEAD + 2
            cells = []
            for k, (vpn, vaddr) in enumerate(pages):
                cells.append((vpn, vaddr, QRectF(10 + (k % cols) * (cell + self.GAP), y + (k // cols) * (cell + self.GAP), cell, cell)))
            rows = (len(pages) + cols - 1) // cols
            y += rows * (cell + self.GAP) + 12
            self._layout.append((name, head, cells))
        if self.minimumHeight() != max(80, y):
            self.setMinimumHeight(max(80, y))

    def resizeEvent(self, e):
        self._relayout()
        super().resizeEvent(e)

    def _page_state(self, vpn):
        if not self.state:
            return "never", -1, None
        i = self.state.resident(self.pid, vpn)
        if i >= 0:
            return "resident", i, self.state.frames[i]
        if (self.pid, vpn) in self.state.seen:
            return "swapped", -1, None
        return "never", -1, None

    def event(self, e):
        if e.type() == QEvent.ToolTip:
            for name, head, cells in self._layout:
                for vpn, vaddr, r in cells:
                    if r.contains(QPointF(e.pos())):
                        st, fi, f = self._page_state(vpn)
                        txt = "%s page, vpn %s\nvirtual address 0x%08x\n" % (name, _hex(vpn), vaddr)
                        if st == "resident":
                            txt += "in frame %d%s" % (fi, ", dirty" if f[2] else ", clean")
                        elif st == "swapped":
                            txt += "not in memory (was loaded before; evicted)"
                        else:
                            txt += "not in memory (never touched yet)"
                        QToolTip.showText(e.globalPos(), txt, self)
                        return True
            QToolTip.hideText()
            return True
        return super().event(e)

    def paintEvent(self, _):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.fillRect(self.rect(), QColor(THEME["panel"]))
        if not self._layout:
            p.setPen(QColor(THEME["muted"]))
            p.setFont(_font(10))
            p.drawText(self.rect(), Qt.AlignCenter, "No page table yet")
            return
        col = pid_color(self.pid)
        cell = self._cell()
        for name, head, cells in self._layout:
            resident = sum(1 for vpn, _, _ in cells if self._page_state(vpn)[0] == "resident")
            lo = cells[0][1] if cells else 0
            hi = cells[-1][1] + self.page_size - 1 if cells else 0
            p.setPen(QColor(THEME["text"]))
            p.setFont(_font(10, bold=True))
            p.drawText(head, Qt.AlignLeft | Qt.AlignVCenter, name.upper())
            p.setPen(QColor(THEME["muted"]))
            p.setFont(_font(9, mono=True))
            p.drawText(head.adjusted(80, 0, 0, 0), Qt.AlignLeft | Qt.AlignVCenter,
                       "0x%08x – 0x%08x   %d pages, %d in memory" % (lo, hi, len(cells), resident))
            for vpn, vaddr, r in cells:
                st, fi, f = self._page_state(vpn)
                path = QPainterPath()
                path.addRoundedRect(r, 3, 3)
                if st == "resident":
                    p.setPen(Qt.NoPen)
                    p.setBrush(col)
                    p.drawPath(path)
                    if f[2]:
                        p.setBrush(QColor(THEME["warn"]))
                        p.drawRect(QRectF(r.left() + 2, r.bottom() - 4, r.width() - 4, 3))
                    if self.state.hl_frames.get(fi) == "load":
                        p.setPen(QPen(QColor("#ffffff"), 2))
                        p.setBrush(Qt.NoBrush)
                        p.drawPath(path)
                    if cell >= 26:
                        p.setPen(QColor("#10131a"))
                        p.setFont(_font(8.5, bold=True, mono=True))
                        p.drawText(r, Qt.AlignCenter, "F%d" % fi)
                elif st == "swapped":
                    p.setPen(QPen(_tint(col, 200), 1.3))
                    p.setBrush(_tint(col, 28))
                    p.drawPath(path)
                    p.setPen(QPen(_tint(col, 130), 1))
                    p.drawLine(QPointF(r.left() + 3, r.bottom() - 3), QPointF(r.right() - 3, r.top() + 3))
                else:
                    p.setPen(QPen(QColor(THEME["border"]), 1))
                    p.setBrush(QColor(THEME["bg"]))
                    p.drawPath(path)


# ============================================================================================ timeline strip
class TimelineStrip(QWidget):
    """A bar for the whole run: ticks mark faults / switches / exits, click or drag to move."""
    seek = pyqtSignal(int)

    def __init__(self):
        super().__init__()
        self.tl = None
        self.pos = -1
        self.setFixedHeight(40)
        self.setMinimumWidth(160)
        self.setFocusPolicy(Qt.StrongFocus)
        self.setCursor(Qt.PointingHandCursor)
        self._cache = None
        self.setToolTip("Click or drag to move through the run. Left/Right arrows step; PageUp/PageDown jump between page faults.")

    def set_timeline(self, tl):
        self.tl = tl
        self.pos = -1
        self._cache = None
        self.update()

    def set_pos(self, i):
        self.pos = i
        self.update()

    def resizeEvent(self, e):
        self._cache = None
        super().resizeEvent(e)

    def _x(self, i):
        n = len(self.tl)
        return 8 + (self.width() - 16) * (i + 1) / float(n) if n else 8

    def _index(self, x):
        n = len(self.tl)
        return max(-1, min(n - 1, int(round((x - 8) / max(1.0, self.width() - 16) * n)) - 1))

    def mousePressEvent(self, e):
        if self.tl and len(self.tl):
            self.setFocus()
            self.seek.emit(self._index(e.x()))

    def mouseMoveEvent(self, e):
        if self.tl and len(self.tl) and e.buttons() & Qt.LeftButton:
            self.seek.emit(self._index(e.x()))

    def keyPressEvent(self, e):
        if not self.tl:
            return
        k = e.key()
        if k == Qt.Key_Right:
            self.seek.emit(min(self.pos + 1, len(self.tl) - 1))
        elif k == Qt.Key_Left:
            self.seek.emit(max(self.pos - 1, -1))
        elif k == Qt.Key_PageDown:
            self.seek.emit(self.tl.next_fault(self.pos))
        elif k == Qt.Key_PageUp:
            self.seek.emit(self.tl.prev_fault(self.pos))
        elif k == Qt.Key_Home:
            self.seek.emit(-1)
        elif k == Qt.Key_End:
            self.seek.emit(len(self.tl) - 1)
        else:
            super().keyPressEvent(e)

    def _render(self):
        pm = QPixmap(self.size())
        pm.fill(QColor(THEME["panel"]))
        p = QPainter(pm)
        r = QRectF(8, 8, self.width() - 16, self.height() - 16)
        p.setPen(Qt.NoPen)
        p.setBrush(QColor(THEME["raised"]))
        p.drawRoundedRect(r, 4, 4)
        if self.tl and len(self.tl):
            cols = {"L": QColor(THEME["bad"]), "E": QColor("#ff2d55"), "S": QColor(THEME["accent"]), "X": QColor("#aab2c0"),
                    "B": QColor(THEME["good"])}
            drawn = set()
            for order in ("S", "B", "X", "L", "E"):      # faults on top
                p.setPen(QPen(cols[order], 1.4))
                for i in self.tl.event_idx:
                    rec = self.tl.records[i]
                    if rec[0] != order:
                        continue
                    x = int(self._x(i))
                    if (order, x) in drawn:
                        continue
                    drawn.add((order, x))
                    p.drawLine(x, int(r.top()) + 2, x, int(r.bottom()) - 2)
        p.end()
        return pm

    def paintEvent(self, _):
        p = QPainter(self)
        if self._cache is None or self._cache.size() != self.size():
            self._cache = self._render()
        p.drawPixmap(0, 0, self._cache)
        if self.tl and len(self.tl) and self.pos >= -1:
            x = self._x(self.pos)
            p.setRenderHint(QPainter.Antialiasing)
            p.setPen(QPen(QColor("#ffffff"), 2))
            p.drawLine(QPointF(x, 3), QPointF(x, self.height() - 3))
            p.setBrush(QColor("#ffffff"))
            p.setPen(Qt.NoPen)
            p.drawEllipse(QPointF(x, 5), 3.5, 3.5)
        if self.hasFocus():
            p.setPen(QPen(QColor(THEME["accent"]), 1))
            p.setBrush(Qt.NoBrush)
            p.drawRoundedRect(QRectF(0.5, 0.5, self.width() - 1, self.height() - 1), 4, 4)


# ============================================================================================ charts
class ChartWidget(QWidget):
    """Base for the charts: title, plot area, a cursor at the current access, click to seek."""
    seek_access = pyqtSignal(int)
    L, R, T, B = 74, 16, 30, 44

    def __init__(self, title, hint=""):
        super().__init__()
        self.title = title
        self.hint = hint
        self.tl = None
        self.cursor = 0
        self._cache = None
        self.setMinimumHeight(230)
        self.setMouseTracking(False)
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Expanding)

    def set_timeline(self, tl, **kw):
        self.tl = tl
        self._cache = None
        if tl is not None:
            self.prepare(tl, **kw)
        self.update()

    def prepare(self, tl, **kw):
        pass

    def set_cursor(self, acc):
        self.cursor = acc
        self.update()

    def resizeEvent(self, e):
        self._cache = None
        super().resizeEvent(e)

    def plot(self):
        return QRectF(self.L, self.T, max(10, self.width() - self.L - self.R), max(10, self.height() - self.T - self.B))

    def xmax(self):
        return max(1, self.tl.total_accesses) if self.tl else 1

    def sx(self, acc):
        r = self.plot()
        return r.left() + r.width() * acc / float(self.xmax())

    def mousePressEvent(self, e):
        self._seek(e)

    def mouseMoveEvent(self, e):
        if e.buttons() & Qt.LeftButton:
            self._seek(e)

    def _seek(self, e):
        if not self.tl:
            return
        r = self.plot()
        acc = int(max(0.0, min(1.0, (e.x() - r.left()) / r.width())) * self.xmax())
        self.seek_access.emit(acc)

    def draw_frame(self, p):
        r = self.plot()
        p.fillRect(self.rect(), QColor(THEME["panel"]))
        p.setPen(QColor(THEME["text"]))
        p.setFont(_font(10, bold=True))
        p.drawText(QRectF(10, 4, self.width() - 20, 22), Qt.AlignLeft | Qt.AlignVCenter, self.title)
        if self.hint:
            p.setPen(QColor(THEME["muted"]))
            p.setFont(_font(8.5))
            p.drawText(QRectF(10, 4, self.width() - 20, 22), Qt.AlignRight | Qt.AlignVCenter, self.hint)
        p.setPen(QPen(QColor(THEME["border"]), 1))
        p.setBrush(QColor(THEME["bg"]))
        p.drawRect(r)
        # x axis ticks
        p.setFont(_font(8.5, mono=True))
        for k in range(5):
            x = r.left() + r.width() * k / 4.0
            p.setPen(QPen(QColor(THEME["border"]), 1, Qt.DotLine))
            p.drawLine(QPointF(x, r.top()), QPointF(x, r.bottom()))
            p.setPen(QColor(THEME["muted"]))
            val = int(self.xmax() * k / 4.0)
            p.drawText(QRectF(x - 40, r.bottom() + 3, 80, 16), Qt.AlignCenter, "{:,}".format(val))
        p.setPen(QColor(THEME["muted"]))
        p.drawText(QRectF(r.left(), r.bottom() + 20, r.width(), 16), Qt.AlignCenter, "memory accesses so far")

    def paintEvent(self, _):
        p = QPainter(self)
        if self._cache is None or self._cache.size() != self.size():
            pm = QPixmap(self.size())
            q = QPainter(pm)
            q.setRenderHint(QPainter.Antialiasing)
            self.draw_frame(q)
            if self.tl and len(self.tl):
                self.draw_data(q)
            else:
                q.setPen(QColor(THEME["muted"]))
                q.setFont(_font(10))
                q.drawText(self.plot(), Qt.AlignCenter, "No data yet")
            q.end()
            self._cache = pm
        p.drawPixmap(0, 0, self._cache)
        if self.tl and len(self.tl):
            r = self.plot()
            x = self.sx(self.cursor)
            p.setPen(QPen(QColor("#ffffff"), 1.6))
            p.drawLine(QPointF(x, r.top()), QPointF(x, r.bottom()))

    def draw_data(self, p):
        pass


class AccessPattern(ChartWidget):
    """Which page is touched when. Each horizontal run is a burst of accesses to one page."""

    def __init__(self):
        super().__init__("Page access pattern", "each row is a page; red dots are page faults; click to jump")
        self.rows = {}
        self.region_of = lambda pid, vpn: ""
        self.faults = []

    def prepare(self, tl, region_of=None):
        if region_of:
            self.region_of = region_of
        pages = sorted({(r[2], r[3]) for r in tl.records if r[0] in ("A", "L")})
        self.rows = {pg: i for i, pg in enumerate(pages)}
        self.pages = pages
        self.runs = []
        prev = 0
        for i, r in enumerate(tl.records):
            if r[0] == "A":
                self.runs.append((prev, tl.acc_end[i], self.rows[(r[2], r[3])], r[2], r[4]))
            prev = tl.acc_end[i]
        self.faults = [(tl.acc_end[i], self.rows[(r[2], r[3])], r[2], r[6] >= 0) for i, r in enumerate(tl.records) if r[0] == "L"]

    def draw_data(self, p):
        r = self.plot()
        n = max(1, len(self.pages))
        rowh = r.height() / float(n)
        # region bands and labels
        last = None
        start = 0
        bands = []
        for i, (pid, vpn) in enumerate(self.pages):
            key = (pid, self.region_of(pid, vpn))
            if key != last:
                if last is not None:
                    bands.append((last, start, i))
                last, start = key, i
        if last is not None:
            bands.append((last, start, n))
        p.setFont(_font(8.5))
        for k, ((pid, reg), a, b) in enumerate(bands):
            y0, y1 = r.top() + a * rowh, r.top() + b * rowh
            if k % 2 == 0:
                p.fillRect(QRectF(r.left(), y0, r.width(), y1 - y0), _tint(QColor(THEME["raised"]), 110))
            p.setPen(QPen(QColor(THEME["border"]), 1))
            p.drawLine(QPointF(r.left(), y0), QPointF(r.right(), y0))
            if y1 - y0 >= 11:
                p.setPen(pid_color(pid))
                p.drawText(QRectF(4, y0, self.L - 8, y1 - y0), Qt.AlignRight | Qt.AlignVCenter, "P%d %s" % (pid, reg or ""))
        h = max(1.0, min(rowh * 0.8, 6.0))
        for a, b, row, pid, typ in self.runs:
            y = r.top() + (row + 0.5) * rowh
            x0, x1 = self.sx(a), self.sx(b)
            c = pid_color(pid)
            if typ == "F":
                c = _tint(c, 150)
            p.fillRect(QRectF(x0, y - h / 2, max(1.5, x1 - x0), h), c)
        for acc, row, pid, evict in self.faults:
            y = r.top() + (row + 0.5) * rowh
            p.setPen(QPen(QColor("#10131a"), 1))
            p.setBrush(QColor(THEME["bad"]))
            p.drawEllipse(QPointF(self.sx(max(0, acc - 1)), y), 3.4, 3.4)


class FaultCurves(ChartWidget):
    def __init__(self):
        super().__init__("Cumulative page faults, evictions and write-backs", "steeper = thrashing")
        self.series = []

    def prepare(self, tl, **kw):
        f = e = w = 0
        pts = [(0, 0, 0, 0)]
        for i, r in enumerate(tl.records):
            if r[0] == "L":
                f += 1
                if r[6] >= 0:
                    e += 1
                    w += 1 if r[8] else 0
                pts.append((tl.acc_end[i], f, e, w))
            elif r[0] == "E":
                f += 1
                pts.append((tl.acc_end[i], f, e, w))
        pts.append((tl.total_accesses, f, e, w))
        self.pts = pts
        self.ymax = max(1, f)

    def draw_data(self, p):
        r = self.plot()
        p.setFont(_font(8.5, mono=True))
        for k in range(5):
            y = r.bottom() - r.height() * k / 4.0
            p.setPen(QPen(QColor(THEME["border"]), 1, Qt.DotLine))
            p.drawLine(QPointF(r.left(), y), QPointF(r.right(), y))
            p.setPen(QColor(THEME["muted"]))
            p.drawText(QRectF(0, y - 8, self.L - 6, 16), Qt.AlignRight | Qt.AlignVCenter, "{:,}".format(int(round(self.ymax * k / 4.0))))
        for idx, color, name in ((1, THEME["bad"], "page faults"), (2, THEME["warn"], "evictions"), (3, THEME["accent"], "dirty write-backs")):
            path = QPainterPath()
            first = True
            lastv = 0
            for pt in self.pts:
                x = self.sx(pt[0])
                if first:
                    path.moveTo(x, r.bottom())
                    first = False
                path.lineTo(x, r.bottom() - r.height() * lastv / self.ymax)       # step: value changes at the fault
                lastv = pt[idx]
                path.lineTo(x, r.bottom() - r.height() * lastv / self.ymax)
            p.setPen(QPen(QColor(color), 1.8))
            p.setBrush(Qt.NoBrush)
            p.drawPath(path)
        x = r.left() + 10
        for color, name in ((THEME["bad"], "page faults"), (THEME["warn"], "evictions"), (THEME["accent"], "dirty write-backs")):
            p.setPen(Qt.NoPen)
            p.setBrush(QColor(color))
            p.drawRect(QRectF(x, r.top() + 8, 12, 4))
            p.setPen(QColor(THEME["text"]))
            p.setFont(_font(8.5))
            p.drawText(QRectF(x + 16, r.top() + 2, 130, 16), Qt.AlignLeft | Qt.AlignVCenter, name)
            x += 140


class FrameShare(ChartWidget):
    """How many frames each process holds as time goes on (stacked)."""

    def __init__(self):
        super().__init__("Physical frames held by each process", "full height = all frames in use")
        self.pts = []

    def prepare(self, tl, **kw):
        occ = {}
        self.nframes = max(1, tl.nframes)
        pts = [(0, {})]
        for i, r in enumerate(tl.records):
            changed = False
            if r[0] == "L":
                occ[r[2]] = occ.get(r[2], 0) + 1
                if r[6] >= 0:
                    occ[r[6]] = occ.get(r[6], 0) - 1
                changed = True
            elif r[0] == "R":
                occ[r[2]] = occ.get(r[2], 0) - 1
                changed = True
            if changed:
                pts.append((tl.acc_end[i], dict(occ)))
        pts.append((tl.total_accesses, dict(occ)))
        self.pts = pts
        self.pids = sorted({pid for _, d in pts for pid in d})

    def draw_data(self, p):
        r = self.plot()
        p.setFont(_font(8.5, mono=True))
        for k in range(5):
            y = r.bottom() - r.height() * k / 4.0
            p.setPen(QPen(QColor(THEME["border"]), 1, Qt.DotLine))
            p.drawLine(QPointF(r.left(), y), QPointF(r.right(), y))
            p.setPen(QColor(THEME["muted"]))
            p.drawText(QRectF(0, y - 8, self.L - 6, 16), Qt.AlignRight | Qt.AlignVCenter, "%d" % int(round(self.nframes * k / 4.0)))
        unit = r.height() / float(self.nframes)
        for j in range(len(self.pts) - 1):
            acc0, d = self.pts[j]
            acc1 = self.pts[j + 1][0]
            x0, x1 = self.sx(acc0), self.sx(acc1)
            base = r.bottom()
            for pid in self.pids:
                h = max(0, d.get(pid, 0)) * unit
                if h > 0:
                    p.fillRect(QRectF(x0, base - h, max(1.0, x1 - x0), h), _tint(pid_color(pid), 200))
                base -= h


# ============================================================================================ dashboard
class VmDashboard(QWidget):
    """The memory map, charts and playback controls."""
    stateChanged = pyqtSignal(dict)
    SPEEDS = [("Slow", 700), ("Normal", 280), ("Fast", 90), ("Very fast", 20)]

    def __init__(self):
        super().__init__()
        self.tl = None
        self.pos = -1
        self.names = {}
        self.region_map = {}
        self.describer = None
        self.timer = QTimer(self)
        self.timer.timeout.connect(self._tick)

        outer = QVBoxLayout(self)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(8)

        self.state = None
        self.tabs = QTabWidget()
        outer.addWidget(self.tabs, 1)

        # ---- memory map page
        self.map_page = QWidget()
        ml = QVBoxLayout(self.map_page)
        ml.setContentsMargins(0, 0, 0, 0)
        ml.setSpacing(8)
        self.legend = QLabel()
        self.legend.setTextFormat(Qt.RichText)
        self.legend.setWordWrap(True)
        ml.addWidget(self.legend)
        self.map_split = QSplitter(Qt.Horizontal)
        self.map_split.setChildrenCollapsible(False)
        self.frames = FrameGrid()
        self.tlbv = TlbView()
        self.space = AddressSpace()
        self.left_split = QSplitter(Qt.Vertical)
        self.left_split.setChildrenCollapsible(False)
        self.left_split.addWidget(self._panel("Physical memory (frames)",
                                              "The machine's RAM, one tile per frame. A tile shows which process page it holds. "
                                              "D = dirty (changed since loaded), green dot = accessed since loaded.", self.frames, True))
        self.left_split.addWidget(self._panel("TLB", "Recent translations (virtual page -> frame) the CPU can reuse without walking the page table.",
                                              self.tlbv, True))
        self.left_split.setStretchFactor(0, 3)
        self.left_split.setStretchFactor(1, 1)
        self.right_split = QSplitter(Qt.Vertical)
        self.right_split.setChildrenCollapsible(False)
        self.proc_pick = QComboBox()
        self.proc_pick.setToolTip("Which process's virtual address space to draw. 'Running' follows the process on the CPU.")
        self.proc_pick.currentIndexChanged.connect(self._proc_changed)
        self.right_split.addWidget(self._panel("Virtual address space", "The pages a process may use. Filled = in a frame; hatched = "
                                               "evicted earlier (lives in the backing store); empty = never touched yet.",
                                               self.space, True, extra=self.proc_pick))
        self.log = QTextBrowser()
        self.log.setFont(_font(9.5))
        self.right_split.addWidget(self._panel("What is happening", "Recent kernel events, newest first. The current one is highlighted.",
                                               self.log, False))
        self.right_split.setStretchFactor(0, 4)
        self.right_split.setStretchFactor(1, 3)
        self.map_split.addWidget(self.left_split)
        self.map_split.addWidget(self.right_split)
        self.map_split.setStretchFactor(0, 5)
        self.map_split.setStretchFactor(1, 4)
        ml.addWidget(self.map_split, 1)

        # ---- charts page
        self.access_chart = AccessPattern()
        self.fault_chart = FaultCurves()
        self.share_chart = FrameShare()
        self.charts = [self.access_chart, self.fault_chart, self.share_chart]
        chart_body = QWidget()
        cbl = QVBoxLayout(chart_body)
        cbl.setContentsMargins(0, 0, 6, 0)
        cbl.setSpacing(8)
        for c in self.charts:
            c.seek_access.connect(self._seek_access)
            cbl.addWidget(c)
        self.chart_split = QScrollArea()
        self.chart_split.setWidgetResizable(True)
        self.chart_split.setFrameShape(QFrame.NoFrame)
        self.chart_split.setWidget(chart_body)

        chart_page = QWidget()
        cl = QVBoxLayout(chart_page)
        cl.setContentsMargins(0, 0, 0, 0)
        cl.addWidget(self.chart_split)
        self.tabs.addTab(self.map_page, "Memory Map")
        self.tabs.addTab(chart_page, "Charts")

        # transport controls
        bar = QFrame()
        bar.setObjectName("StatCard")
        bl = QVBoxLayout(bar)
        bl.setContentsMargins(12, 8, 12, 8)
        bl.setSpacing(6)
        head = QHBoxLayout()
        cap = QLabel("Timeline of the run")
        cap.setStyleSheet("font-weight: 600;")
        cap.setToolTip("Click or drag to move through the run. Red = page fault, blue = context switch, green = sbrk, grey = process exit.")
        head.addWidget(cap)
        head.addStretch(1)
        self.pos_label = QLabel("")
        self.pos_label.setFont(_font(9.5, mono=True))
        head.addWidget(self.pos_label)
        bl.addLayout(head)
        self.strip = TimelineStrip()
        self.strip.seek.connect(self.seek)
        bl.addWidget(self.strip)
        row = QHBoxLayout()
        row.setSpacing(6)

        def button(text, tip, slot, width=None):
            b = QPushButton(text)
            b.setToolTip(tip)
            b.clicked.connect(slot)
            if width:
                b.setFixedWidth(width)
            row.addWidget(b)
            return b

        button("|◀", "Back to the start (Home)", lambda: self.seek(-1), 44)
        button("◀ Fault", "Previous page fault (PageUp)", lambda: self.seek(self.tl.prev_fault(self.pos)) if self.tl else None, 96)
        button("◀ Step", "Back one step (Left arrow)", lambda: self.step(-1), 92)
        self.play_btn = button("▶ Play", "Replay the run from here", self.toggle_play, 96)
        button("Step ▶", "Forward one step (Right arrow)", lambda: self.step(1), 92)
        button("Fault ▶", "Next page fault (PageDown)", lambda: self.seek(self.tl.next_fault(self.pos)) if self.tl else None, 96)
        button("▶|", "Jump to the end of the run (End)", lambda: self.seek(len(self.tl) - 1) if self.tl else None, 44)
        row.addSpacing(8)
        row.addWidget(QLabel("Speed"))
        self.speed = QComboBox()
        for name, _ in self.SPEEDS:
            self.speed.addItem(name)
        self.speed.setCurrentIndex(1)
        self.speed.currentIndexChanged.connect(self._speed_changed)
        row.addWidget(self.speed)
        self.skip_plain = QCheckBox("Step over plain accesses")
        self.skip_plain.setChecked(True)
        self.skip_plain.setToolTip("When on, Step and Play jump from one kernel event to the next (faults, switches, TLB fills) "
                                   "instead of stopping at every single memory access.")
        row.addWidget(self.skip_plain)
        row.addStretch(1)
        bl.addLayout(row)
        outer.addWidget(bar)
        self.bar = bar
        self.tabs.currentChanged.connect(lambda i: self.bar.setVisible(i < 2))

        self.clear()

    # ---- panels
    def _panel(self, title, tip, widget, scroll, extra=None):
        box = QFrame()
        box.setObjectName("StatCard")
        lay = QVBoxLayout(box)
        lay.setContentsMargins(10, 8, 10, 10)
        lay.setSpacing(6)
        head = QHBoxLayout()
        t = QLabel(title)
        t.setStyleSheet("font-weight: 600;")
        t.setToolTip(tip)
        head.addWidget(t)
        info = QLabel("ⓘ")
        info.setToolTip(tip)
        info.setStyleSheet("color: %s;" % THEME["muted"])
        head.addWidget(info)
        head.addStretch(1)
        if extra is not None:
            head.addWidget(extra)
        lay.addLayout(head)
        if scroll:
            sa = QScrollArea()
            sa.setWidgetResizable(True)
            sa.setFrameShape(QFrame.NoFrame)
            sa.setWidget(widget)
            lay.addWidget(sa, 1)
        else:
            lay.addWidget(widget, 1)
        return box

    # ---- data
    def clear(self):
        self.timer.stop()
        self.play_btn.setText("▶ Play")
        self.tl = None
        self.pos = -1
        self.names = {}
        self.region_map = {}
        self.frames.set_data(0, lambda p, v: "")
        self.tlbv.set_data(0)
        self.space.set_data({}, 256)
        self.strip.set_timeline(None)
        for c in self.charts:
            c.set_timeline(None)
        self.log.setHtml("<span style='color:%s'>Enable virtual memory in the options panel and run a program. "
                         "This view then replays what the memory manager did.</span>" % THEME["muted"])
        self.legend.setText("")
        self.pos_label.setText("no timeline")
        self.proc_pick.blockSignals(True)
        self.proc_pick.clear()
        self.proc_pick.blockSignals(False)

    def load(self, timeline, regions, names):
        """regions: pid -> [(region name, [(vpn, vaddr)])]; names: pid -> program name"""
        self.timer.stop()
        self.play_btn.setText("▶ Play")
        self.tl = timeline
        self.names = names
        self.region_map = {}
        for pid, regs in regions.items():
            for name, pages in regs:
                for vpn, _ in pages:
                    self.region_map[(pid, vpn)] = name
        region_of = lambda pid, vpn: self.region_map.get((pid, vpn), "")
        self.describer = Describer(timeline, names, region_of)
        self.frames.set_data(timeline.nframes, region_of)
        self.tlbv.set_data(timeline.ntlb)
        self.space.set_data(regions, timeline.page_size)
        self.strip.set_timeline(timeline)
        self.access_chart.set_timeline(timeline, region_of=region_of)
        self.fault_chart.set_timeline(timeline)
        self.share_chart.set_timeline(timeline)
        self.proc_pick.blockSignals(True)
        current = self.proc_pick.currentData()
        self.proc_pick.clear()
        self.proc_pick.addItem("Running process", 0)
        for pid in sorted(set(regions) | set(timeline.pids)):
            self.proc_pick.addItem("P%d  %s" % (pid, names.get(pid, "")), pid)
        i = self.proc_pick.findData(current if current is not None else 0)
        self.proc_pick.setCurrentIndex(max(0, i))
        self.proc_pick.blockSignals(False)
        legend = ["<span style='color:%s'>Process colours:</span>" % THEME["muted"]]
        for pid in sorted(set(regions) | set(timeline.pids)):
            legend.append("<span style='color:%s'>■</span> P%d %s" % (PID_COLORS[(pid - 1) % len(PID_COLORS)], pid, names.get(pid, "")))
        legend.append("&nbsp;&nbsp;<span style='color:%s'>D</span> dirty &nbsp;<span style='color:%s'>●</span> accessed &nbsp;"
                      "<span style='color:#ffffff'>□</span> just loaded" % (THEME["warn"], THEME["good"]))
        if timeline.truncated:
            legend.append("<span style='color:%s'>&nbsp;&nbsp;(timeline was truncated: very long run)</span>" % THEME["warn"])
        self.legend.setText(" &nbsp; ".join(legend))
        self.seek(len(timeline) - 1)

    def has_data(self):
        return self.tl is not None

    # ---- navigation
    def seek(self, index):
        if not self.tl:
            return
        index = max(-1, min(index, len(self.tl) - 1))
        self.pos = index
        state = self.tl.state_at(index)
        self.state = state
        self.frames.set_state(state)
        self.tlbv.set_state(state)
        self.space.set_state(state)
        pid = self.proc_pick.currentData()
        want = state.cur_pid if not pid else pid
        if want and want != self.space.pid:
            self.space.set_pid(want)
        else:
            self.space.set_state(state)
        self.strip.set_pos(index)
        acc = self.tl.acc_end[index] if index >= 0 else 0
        for c in self.charts:
            c.set_cursor(acc)
        self.pos_label.setText("t = %s cycles   access %s / %s   record %s / %s" % (
            "{:,}".format(self.tl.times[index] if index >= 0 else 0), "{:,}".format(acc), "{:,}".format(self.tl.total_accesses),
            "{:,}".format(index + 1), "{:,}".format(len(self.tl))))
        self._write_log(index)
        self.stateChanged.emit(state.summary())

    def _write_log(self, index):
        if index < 0:
            self.log.setHtml("<span style='color:%s'>Start of the run: all frames are free. Press Play, or Step, to watch the "
                             "memory manager work.</span>" % THEME["muted"])
            return
        # the last few non-access records up to the cursor, plus the current one
        recs = []
        j = index
        while j >= 0 and len(recs) < 14:
            r = self.tl.records[j]
            if j == index or r[0] not in ("A", "T", "I"):
                recs.append((j, r))
            j -= 1
        out = []
        for n, (j, r) in enumerate(recs):
            color = {"L": THEME["bad"], "E": "#ff2d55", "S": THEME["accent"], "X": "#aab2c0", "B": THEME["good"],
                     "R": THEME["muted"], "A": THEME["text"], "T": THEME["muted"], "I": THEME["muted"]}[r[0]]
            body = self.describer.text(r).replace("&", "&amp;").replace("<", "&lt;")
            bg = "background:%s;" % THEME["highlight"] if n == 0 else ""
            out.append("<div style='%s margin-bottom:6px; padding:3px 5px;'><span style='color:%s'><b>%s</b></span> "
                       "<span style='color:%s'>t=%d</span><br>%s</div>" % (bg, color, self.describer.tag(r).upper(), THEME["muted"], r[1], body))
        self.log.setHtml("".join(out))

    def step(self, direction):
        if not self.tl:
            return
        if self.skip_plain.isChecked():
            self.seek(self.tl.next_event(self.pos) if direction > 0 else self.tl.prev_event(self.pos))
        else:
            self.seek(self.pos + direction)

    def _seek_access(self, acc):
        if self.tl:
            self.seek(self.tl.index_for_access(acc))

    def seek_time(self, t):
        if self.tl:
            self.seek(self.tl.index_for_time(t))

    def _proc_changed(self, _=None):
        pid = self.proc_pick.currentData()
        if self.tl and pid:
            self.space.set_pid(pid)
        elif self.tl and getattr(self, "state", None):
            self.space.set_pid(self.state.cur_pid)

    # ---- playback
    def toggle_play(self):
        if self.timer.isActive():
            self.timer.stop()
            self.play_btn.setText("▶ Play")
            return
        if not self.tl:
            return
        if self.pos >= len(self.tl) - 1:
            self.seek(-1)
        self.timer.start(self.SPEEDS[self.speed.currentIndex()][1])
        self.play_btn.setText("|| Pause")

    def _speed_changed(self, _=None):
        if self.timer.isActive():
            self.timer.start(self.SPEEDS[self.speed.currentIndex()][1])

    def _tick(self):
        if not self.tl or self.pos >= len(self.tl) - 1:
            self.timer.stop()
            self.play_btn.setText("▶ Play")
            return
        self.step(1)
        if self.pos >= len(self.tl) - 1:
            self.timer.stop()
            self.play_btn.setText("▶ Play")


# ============================================================================================ guide
GUIDE_SECTIONS = [
    ("overview", "Overview",
     """<h2>What you are looking at</h2>
<p>With <b>Virtual memory</b> ticked in the options panel, every program runs in its own <i>virtual address space</i>
instead of directly on the simulated RAM. The simulator then behaves like a small operating system plus MMU:</p>
<ul>
<li>Each process sees addresses from 0 to 4 GB. Only the pages it actually touches are put into physical <b>frames</b>
(<i>demand paging</i>).</li>
<li>A <b>page table</b> maps virtual pages to frames. A <b>TLB</b> caches recent translations so the CPU rarely has to walk it.</li>
<li>When a page is not in a frame, a <b>page fault</b> happens. The pipeline is squashed back to the faulting instruction,
the kernel loads the page (evicting another one if every frame is taken), and the instruction restarts.</li>
<li>Which page is evicted is decided by the <b>replacement policy</b> (FIFO, LRU, Clock or Optimal).</li>
<li>With several programs selected they run as separate processes, taking turns on the CPU.</li>
</ul>
<p>The point of all this is that the program cannot tell: results are the same as without virtual memory, only slower
(page faults cost cycles). This tab lets you watch the machinery work.</p>
<h3>Quick start</h3>
<ol>
<li>Tick <b>Enable virtual memory</b> in the options panel. Pick a small number of frames (3 or 4) and a small page size
(64) so that paging is easy to see.</li>
<li>Press <b>Run</b> (or step through the pipeline).</li>
<li>Open this tab. The view starts at the end of the run. Press <b>Play</b> to watch it from the start, or use
<b>Fault &#9654;</b> to jump from one page fault to the next.</li>
</ol>"""),
    ("map", "Memory Map",
     """<h2>Memory Map</h2>
<p>Everything on this page shows the machine <i>at the moment marked on the timeline bar</i>.</p>
<h3>Physical memory (frames)</h3>
<p>One tile per frame of simulated RAM. A used tile shows <b>F</b>rame number, the owning process and the virtual page
number it holds (in hex), and the region (code, data, heap, stack). Colour = process.</p>
<ul>
<li><b>D</b> badge: the page is <i>dirty</i>; it was written since it was loaded, so evicting it costs a write-back.</li>
<li>Green dot: accessed since it was loaded (what the Clock policy looks at).</li>
<li>White outline and <b>NEW</b>: the page was loaded by the most recent step.</li>
<li>Dashed tile: free frame.</li>
</ul>
<h3>TLB</h3>
<p>The translation cache. Rows light up blue when freshly filled, green when they just served an access, red when
invalidated (the page was evicted or the process exited). Without a TLB (0 entries) every access walks the page table.</p>
<h3>Virtual address space</h3>
<p>The pages of one process (use the drop-down; <i>Running process</i> follows whichever process is on the CPU), grouped by region.</p>
<ul>
<li><b>Filled</b>: in a frame (small orange bar = dirty; frame number shown when the tiles are large).</li>
<li><b>Hatched</b>: evicted earlier; the contents live in the backing store and will fault back in.</li>
<li><b>Empty</b>: valid but never touched yet. A first touch loads it (code and data from the program image, heap and
stack zero-filled).</li>
</ul>
<p>Hover any tile or page for details.</p>
<h3>What is happening</h3>
<p>The recent kernel events in plain English, newest first, the current one highlighted.</p>"""),
    ("timeline", "Timeline and controls",
     """<h2>Timeline and controls</h2>
<p>The bar along the bottom is the whole run. Coloured ticks mark events:</p>
<ul>
<li><span style="color:#e0645c"><b>red</b></span> page fault, <span style="color:#ff2d55"><b>bright red</b></span> fatal fault (process killed),</li>
<li><span style="color:#4c8dff"><b>blue</b></span> context switch, <span style="color:#2fb47c"><b>green</b></span> heap growth (sbrk),
<span style="color:#aab2c0"><b>grey</b></span> process exit.</li>
</ul>
<p>Click or drag on it to jump anywhere. The same position is the white cursor in the charts, and the numbers in the top
cards (faults, hit rates, ...) are the totals <i>up to that point</i>.</p>
<h3>Buttons</h3>
<ul>
<li><b>|&#9664; / &#9654;|</b> start / end of the run.</li>
<li><b>&#9664; Fault / Fault &#9654;</b> previous / next page fault.</li>
<li><b>&#9664; Step / Step &#9654;</b> one step back / forward.</li>
<li><b>Play</b> replays from the current position. <b>Speed</b> sets the pace.</li>
<li><b>Step over plain accesses</b> (default on): a step is one kernel event (fault, switch, TLB fill ...) rather than every
single memory access. Turn it off to move access by access.</li>
</ul>
<p>Keyboard (click the bar first): Left/Right = step, PageUp/PageDown = previous/next fault, Home/End.</p>"""),
    ("charts", "Charts",
     """<h2>Charts</h2>
<p>All charts share one x axis: <b>memory accesses so far</b> (every instruction fetch, load and store). Click a chart to move
the cursor there.</p>
<h3>Page access pattern</h3>
<p>The classic <i>reference string</i> picture. Each row is one page (grouped by process and region); each horizontal
mark is a run of accesses to that page. Red dots are page faults. Loops show as bands of repeated marks; a long
diagonal means streaming through memory (sequential scan), which no policy can help much; random scatter means poor locality.</p>
<h3>Cumulative page faults, evictions and write-backs</h3>
<p>Flat sections are a working set that fits in memory; steep sections are thrashing. Evictions only start once the frames
are full. Write-backs are evictions of dirty pages (extra disk writes).</p>
<h3>Physical frames held by each process</h3>
<p>Stacked areas, one colour per process. Shows how processes compete for the shared pool of frames.</p>"""),
    ("tables", "Tables and logs",
     """<h2>Tables and logs</h2>
<p>The <b>Tables</b> page lists the same information as text, <i>at the end of the run</i>:</p>
<ul>
<li><b>Page tables</b>: every page of every process, with valid / present / frame / permissions / dirty / referenced bits.
Processes that already exited show their table as it was at exit (marked *).</li>
<li><b>Physical frames</b>, <b>TLB</b>, <b>Processes</b> (per-process faults and hit rates), <b>All statistics</b>.</li>
</ul>
<p>The <b>Logs</b> page has the kernel event log and what the programs printed with <code>ecall</code>.
<b>Double-click</b> a line of the kernel log to jump the Memory Map to that moment.</p>
<p>The <b>Registers</b> and <b>Memory</b> tabs show the process chosen in the selector at the top of this tab.</p>"""),
    ("concepts", "Concepts",
     """<h2>Concepts</h2>
<dl>
<dt><b>Virtual address / page / VPN</b></dt><dd>A program's address is split into a page number (VPN) and an offset in the page.
Page size is set in the options (e.g. 64 bytes).</dd>
<dt><b>Frame</b></dt><dd>A page-sized slot of physical memory. There are only as many as you configure, shared by all processes.</dd>
<dt><b>Page table</b></dt><dd>Per-process map VPN -> frame, plus valid, present, read/write/execute, dirty and referenced bits.</dd>
<dt><b>Page fault</b></dt><dd>The page is legal but not in a frame (<i>non-resident</i>; the kernel loads it), or the address is
not legal / permission is missing (the process is killed).</dd>
<dt><b>Demand paging</b></dt><dd>Pages are loaded on first touch, not when the program starts.</dd>
<dt><b>Eviction, dirty, write-back</b></dt><dd>When memory is full a victim page is removed. If it was changed (dirty) it is written to the
backing store first, which costs extra cycles; a clean page is just dropped.</dd>
<dt><b>Backing store</b></dt><dd>Where pages live when not in a frame (the program image, and evicted pages).</dd>
<dt><b>TLB</b></dt><dd>A small cache of VPN -> frame translations. A miss costs a page-table walk.</dd>
<dt><b>Thrashing</b></dt><dd>So many page faults that the machine does little else; see the cumulative fault chart.</dd>
<dt><b>Context switch</b></dt><dd>With several processes the CPU rotates between them after each time slice (quantum). The TLB is tagged
by process, or flushed on a switch if you choose that option.</dd>
</dl>"""),
    ("policies", "Replacement policies",
     """<h2>Replacement policies</h2>
<p>When a page must be loaded and no frame is free, the policy picks the victim. Try the same program with each policy and
compare the fault curve.</p>
<ul>
<li><b>FIFO</b>: evict the page that has been in memory longest. Simple, but can throw out a page that is used constantly.
(It can even get <i>worse</i> with more frames: Belady's anomaly.)</li>
<li><b>LRU</b>: evict the page unused for the longest time. Close to optimal for programs with locality; needs a record of
every access.</li>
<li><b>Clock</b>: second chance. A hand sweeps the frames; a page whose referenced bit is set gets it cleared and is spared once.
A cheap approximation of LRU.</li>
<li><b>Optimal</b>: evict the page whose next use is furthest in the future. Impossible in real life; the simulator does a
trial run first to learn the future. It is the lower bound the other policies are compared with.</li>
</ul>"""),
    ("options", "Options reference",
     """<h2>Options reference</h2>
<table cellpadding="4">
<tr><td><b>Page size</b></td><td>Bytes per page (16 to 65536). Small pages show paging more clearly.</td></tr>
<tr><td><b>Physical frames</b></td><td>Size of RAM in pages (at least 2). Fewer frames = more faults.</td></tr>
<tr><td><b>TLB entries</b></td><td>0 disables the TLB.</td></tr>
<tr><td><b>Replacement policy</b></td><td>FIFO, LRU, Clock or Optimal.</td></tr>
<tr><td><b>Fault cycles</b></td><td>Time to service a page fault (the pipeline is frozen meanwhile).</td></tr>
<tr><td><b>TLB walk cycles</b></td><td>Cost of a TLB miss.</td></tr>
<tr><td><b>Time slice</b></td><td>Instructions a process runs before the next one gets the CPU.</td></tr>
<tr><td><b>Other programs</b></td><td>Tick more .mc files to run them as additional processes alongside the selected one.</td></tr>
</table>
<p>Everything else (write-back and context-switch cost, flush-on-switch, region sizes ...) can be set on the command line;
see <code>VIRTUAL_MEMORY.md</code>.</p>
<h3>System calls</h3>
<p><code>ecall</code> with the number in a7: 1 print int, 4 print string, 9 sbrk (grow the heap), 10 exit, 11 print char,
17/93 exit with code.</p>"""),
]


class GuideDialog(QDialog):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setWindowTitle("Virtual memory guide")
        self.resize(940, 680)
        lay = QHBoxLayout(self)
        self.index = QListWidget()
        self.index.setFixedWidth(200)
        for key, title, _ in GUIDE_SECTIONS:
            self.index.addItem(title)
        lay.addWidget(self.index)
        self.view = QTextBrowser()
        self.view.setOpenExternalLinks(False)
        lay.addWidget(self.view, 1)
        self.index.currentRowChanged.connect(self.show_section)
        self.index.setCurrentRow(0)

    def show_section(self, row):
        if row < 0:
            return
        body = GUIDE_SECTIONS[row][2]
        css = ("body { color: %(text)s; font-family: '%(font)s'; font-size: 11pt; } h2 { color: %(accent)s; } "
               "h3 { color: %(text)s; margin-bottom: 2px; } li, dd { margin-bottom: 4px; } code { color: %(warn)s; } "
               "dt { margin-top: 8px; }" % dict(THEME, font=UI_FONT))
        self.view.setHtml("<html><head><style>%s</style></head><body>%s</body></html>" % (css, body))
