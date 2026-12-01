import sys
import os
import re
import glob
import json
import subprocess
import vmview
from PyQt5.QtWidgets import (QApplication, QMainWindow, QTabWidget, QWidget, QVBoxLayout,
                            QHBoxLayout, QTableWidget, QTableWidgetItem, QTextEdit,
                            QLabel, QPushButton, QFileDialog, QGridLayout, QGroupBox,
                            QHeaderView, QSplitter, QSplitterHandle, QComboBox, QMessageBox,
                            QProgressBar, QCheckBox, QSlider, QDialog, QRadioButton, QLineEdit,
                            QFrame, QScrollArea, QSizePolicy, QAbstractItemView, QSpinBox, QFormLayout,
                         QListWidget, QListWidgetItem)
from PyQt5.QtCore import Qt, QThread, pyqtSignal, QRectF
from PyQt5.QtWidgets import QShortcut
from PyQt5.QtGui import (QKeySequence, QFont, QColor, QTextCharFormat, QBrush, QPainter, QPen, QFontDatabase,
                         QFontMetrics, QPainterPath)

# ---------------------------------------------------------------------------------------------
# Palette (dark slate with a blue accent)
# ---------------------------------------------------------------------------------------------
DARK_BG = "#12151a"        # window background
LIGHTER_BG = "#191d24"     # panels
LIGHTEST_BG = "#222733"    # raised surfaces: inputs, table headers, cards
BORDER = "#2f3644"
TEXT_COLOR = "#e6e9ef"
MUTED = "#8f99ab"
ACCENT_COLOR = "#4c8dff"
ACCENT_HOVER = "#6ba0ff"
BUTTON_RUN = "#2e9d68"
BUTTON_RUN_HOVER = "#37b27a"
BUTTON_STEP = "#3578d4"
BUTTON_STEP_HOVER = "#4a8ae6"
BUTTON_CONTROL = "#2a3040"          # neutral / secondary buttons
CHECKBOX_COLOR = ACCENT_COLOR
HIGHLIGHT_COLOR = "#33407a"         # cells whose value changed
STAGE_COLORS = ["#4c8dff", "#2fb47c", "#e0a43a", "#a46be6", "#e0645c"]   # IF ID EX MEM WB

UI_FONT = "Sans Serif"
MONO_FONT = "Monospace"


def init_fonts():
    """Pick the nicest installed UI and monospace families (needs a QApplication)."""
    global UI_FONT, MONO_FONT
    families = set(QFontDatabase().families())

    def pick(candidates, fallback):
        for name in candidates:
            if name in families:
                return name
        return fallback

    UI_FONT = pick(["Inter", "Segoe UI", "SF Pro Text", "Noto Sans", "Ubuntu", "Cantarell",
                    "DejaVu Sans", "Arial"], "Sans Serif")
    MONO_FONT = pick(["JetBrains Mono", "Fira Code", "Cascadia Mono", "Consolas", "DejaVu Sans Mono",
                      "Ubuntu Mono", "Liberation Mono", "Courier New"], "Monospace")


_FIELD_RE = re.compile(r"([A-Za-z][A-Za-z0-9 ]*?) = ([^,]+)")


def _num(text):
    text = str(text).strip()
    try:
        return int(text, 16) if text.lower().startswith("0x") else int(text)
    except ValueError:
        return text


def parse_snapshots(text):
    """Parse the simulator's cycle_snapshots.log into a list of per-cycle dicts."""
    snaps, cur = [], None
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("---"):
            continue
        m = re.match(r"Cycle (\d+) Pipeline State", line)
        if m:
            cur = {"clockCycles": int(m.group(1)), "if_id": {"valid": False}, "id_ex": {"valid": False},
                   "ex_mem": {"valid": False}, "mem_wb": {"valid": False}, "wb_valid": False}
            snaps.append(cur)
            continue
        if cur is None or ":" not in line:
            continue
        tag, body = line.split(":", 1)
        if tag == "Process":
            cur["pid"] = int(body.strip() or 0)
            continue
        if tag == "Event":
            cur["event"] = body.strip()
            continue
        if tag not in ("IF", "ID", "EX", "MEM", "WB") or body.strip() == "Bubble":
            continue
        f = {k.strip(): v.strip() for k, v in _FIELD_RE.findall(body)}
        pc = _num(f.get("PC", "0"))
        kind, sub = f.get("Type", ""), f.get("Subtype", "")
        if tag == "IF":
            cur["if_id"].update(valid=True, pc=pc, instruction=_num(f.get("Instruction", "0")))
        elif tag == "ID":
            cur["id_ex"].update(valid=True, pc=pc, instType=kind, subType=sub,
                                rs1=f.get("rs1", ""), rs2=f.get("rs2", ""), rd=f.get("rd", ""))
        elif tag == "EX":
            cur["ex_mem"].update(valid=True, pc=pc, instType=kind, subType=sub,
                                 aluResult=_num(f.get("ALU Result", "0")))
        elif tag == "MEM":
            cur["mem_wb"].update(valid=True, pc=pc, instType=kind, subType=sub)
            if "Read Data" in f:
                cur["mem_wb"]["memData"] = _num(f["Read Data"])
        else:  # WB
            cur.update(wb_valid=True, wb_pc=pc, wb_type=kind, wb_subtype=sub)
            wr = re.search(r"Writing to x(\d+) = (-?\d+)", body)
            if wr:
                cur["wb_reg"], cur["wb_result"] = int(wr.group(1)), int(wr.group(2))
    return snaps


def _sx(value, bits):
    return value - (1 << bits) if value & (1 << (bits - 1)) else value


def disassemble(w, pc=0):
    """Standard RISC-V assembly text for a 32-bit instruction word (the subset this project supports)."""
    op, rd, f3 = w & 0x7F, (w >> 7) & 31, (w >> 12) & 7
    rs1, rs2, f7 = (w >> 15) & 31, (w >> 20) & 31, (w >> 25) & 0x7F
    if op == 0x33:
        names = {(0, 0): "add", (0x20, 0): "sub", (0, 1): "sll", (0, 2): "slt", (0, 3): "sltu", (0, 4): "xor",
                 (0, 5): "srl", (0x20, 5): "sra", (0, 6): "or", (0, 7): "and", (1, 0): "mul", (1, 4): "div",
                 (1, 6): "rem"}
        if (f7, f3) in names:
            return f"{names[(f7, f3)]} x{rd}, x{rs1}, x{rs2}"
    elif op == 0x13:
        imm = _sx(w >> 20, 12)
        if f3 == 1:
            return f"slli x{rd}, x{rs1}, {rs2}"
        if f3 == 5:
            return f"{'srai' if f7 == 0x20 else 'srli'} x{rd}, x{rs1}, {rs2}"
        names = {0: "addi", 2: "slti", 3: "sltiu", 4: "xori", 6: "ori", 7: "andi"}
        return f"{names[f3]} x{rd}, x{rs1}, {imm}"
    elif op == 0x03:
        names = {0: "lb", 1: "lh", 2: "lw", 3: "ld", 4: "lbu", 5: "lhu"}
        if f3 in names:
            return f"{names[f3]} x{rd}, {_sx(w >> 20, 12)}(x{rs1})"
    elif op == 0x23:
        names = {0: "sb", 1: "sh", 2: "sw", 3: "sd"}
        if f3 in names:
            return f"{names[f3]} x{rs2}, {_sx((f7 << 5) | rd, 12)}(x{rs1})"
    elif op == 0x63:
        imm = _sx(((w >> 31) & 1) << 12 | ((w >> 7) & 1) << 11 | ((w >> 25) & 0x3F) << 5 | ((w >> 8) & 0xF) << 1, 13)
        names = {0: "beq", 1: "bne", 4: "blt", 5: "bge", 6: "bltu", 7: "bgeu"}
        if f3 in names:
            return f"{names[f3]} x{rs1}, x{rs2}, 0x{pc + imm:x}"
    elif op == 0x6F:
        imm = _sx(((w >> 31) & 1) << 20 | ((w >> 12) & 0xFF) << 12 | ((w >> 20) & 1) << 11 | ((w >> 21) & 0x3FF) << 1, 21)
        return f"jal x{rd}, 0x{pc + imm:x}"
    elif op == 0x67:
        return f"jalr x{rd}, {_sx(w >> 20, 12)}(x{rs1})"
    elif op == 0x37:
        return f"lui x{rd}, 0x{w >> 12:x}"
    elif op == 0x17:
        return f"auipc x{rd}, 0x{w >> 12:x}"
    return f".word 0x{w:08x}"


class StatCard(QFrame):
    """A big-number summary tile shown above the statistics table."""

    def __init__(self, caption):
        super().__init__()
        self.setObjectName("StatCard")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 10, 16, 10)
        layout.setSpacing(0)
        self.value = QLabel("—")
        self.value.setObjectName("StatValue")
        self.caption = QLabel(caption)
        self.caption.setObjectName("StatCaption")
        layout.addWidget(self.value)
        layout.addWidget(self.caption)

    def setValue(self, text):
        self.value.setText(str(text))


class GripHandle(QSplitterHandle):
    """Splitter handle with a visible grip so the draggable areas are discoverable."""

    def enterEvent(self, event):
        self.update()
        super().enterEvent(event)

    def leaveEvent(self, event):
        self.update()
        super().leaveEvent(event)

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.fillRect(self.rect(), QColor(DARK_BG))
        p.setPen(Qt.NoPen)
        p.setBrush(QColor(ACCENT_COLOR if self.underMouse() else "#4a5468"))
        cx, cy = self.width() / 2.0, self.height() / 2.0
        for k in (-1, 0, 1):
            if self.orientation() == Qt.Horizontal:      # vertical divider, dots stacked vertically
                p.drawEllipse(QRectF(cx - 1.5, cy + k * 7 - 1.5, 3, 3))
            else:
                p.drawEllipse(QRectF(cx + k * 7 - 1.5, cy - 1.5, 3, 3))


class GripSplitter(QSplitter):
    def __init__(self, orientation, parent=None):
        super().__init__(orientation, parent)
        self.setHandleWidth(10)
        self.setChildrenCollapsible(False)

    def createHandle(self):
        return GripHandle(self.orientation(), self)


class SimulatorThread(QThread):
    """Thread for running simulator to avoid freezing GUI"""
    finished = pyqtSignal(bool, str)
    progress = pyqtSignal(str)
    
    def __init__(self, executable_path, input_file, 
                 pipelining=True, 
                 forwarding=True, 
                 print_reg_each_cycle=False, 
                 print_pipeline_reg=True,
                 print_bp_info=False,
                 save_snapshots=False,
                 trace_inst=False,
                 trace_inst_num=None,
                 trace_inst_pc=None,
                 step_mode=False,
                 single_step=False):
        super().__init__()
        self.executable_path = executable_path
        self.input_file = input_file
        self.pipelining = pipelining
        self.forwarding = forwarding
        self.print_reg_each_cycle = print_reg_each_cycle
        self.print_pipeline_reg = print_pipeline_reg
        self.print_bp_info = print_bp_info
        self.save_snapshots = save_snapshots
        self.trace_inst = trace_inst
        self.trace_inst_num = trace_inst_num
        self.trace_inst_pc = trace_inst_pc
        self.step_mode = step_mode
        self.single_step = single_step
        
    def run(self):
        try:
            cmd = [self.executable_path, "--input", self.input_file]
            cmd += list(getattr(self, "extra_args", []))      # virtual memory options and extra processes
            
            # Configure the pipeline mode
            if not self.pipelining:
                cmd.append("--no-pipeline")
                
            # Configure data forwarding
            if not self.forwarding:
                cmd.append("--no-forwarding")
                
            # Configure register printing
            if self.print_reg_each_cycle:
                cmd.append("--print-registers")
                
            # Configure pipeline register printing - only pass when explicitly enabled
            if self.print_pipeline_reg:
                cmd.append("--print-pipeline")
            else:
                # Add flag to disable pipeline register printing if available
                cmd.append("--no-print-pipeline")
                
            # Configure branch predictor info printing
            if self.print_bp_info:
                cmd.append("--print-bp")
                
            # Configure snapshot saving
            if self.save_snapshots:
                cmd.append("--save-snapshots")  
            # Configure instruction tracing
            if self.trace_inst:
                if self.trace_inst_num is not None:
                    cmd.append("--trace")
                    cmd.append(str(self.trace_inst_num))
                elif self.trace_inst_pc is not None:
                    cmd.append("--trace")
                    cmd.append(hex(self.trace_inst_pc))
                    
                # Log the trace configuration
                self.progress.emit(f"Tracing enabled: {'Instruction #' + str(self.trace_inst_num) if self.trace_inst_num is not None else 'PC ' + hex(self.trace_inst_pc) if self.trace_inst_pc is not None else 'No value specified'}")
            
            # Configure step mode
            if self.step_mode:
                cmd.append("--step")
                
                
            self.progress.emit(f"Running command: {' '.join(cmd)}")
            # The simulator reads/writes its files in the current directory, so always run it next to itself.
            process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                       cwd=os.path.dirname(os.path.abspath(self.executable_path)))
            
            # Stream output in real time
            while True:
                output = process.stdout.readline()
                if output == '' and process.poll() is not None:
                    break
                if output:
                    self.progress.emit(output.strip())
            
            # Get the return code
            return_code = process.poll()
            
            # Get any error output
            stderr_output = process.stderr.read()
            
            if return_code == 0:
                self.finished.emit(True, "Simulation completed successfully.")
            else:
                self.finished.emit(False, f"Simulation failed with error code {return_code}. Error: {stderr_output}")
                
        except Exception as e:
            self.finished.emit(False, f"Error running simulation: {str(e)}")

class PipelineVisualizerWidget(QWidget):
    """Draws the five pipeline stages as cards: the instruction each stage holds after a cycle."""

    TITLES = ["Fetch", "Decode", "Execute", "Memory", "Write-back"]
    NAMES = ["IF", "ID", "EX", "MEM", "WB"]

    def __init__(self, parent=None):
        super().__init__(parent)
        self.snapshot = None
        self.setMinimumSize(620, 182)
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Expanding)

    def setSnapshot(self, snapshot):
        """snapshot = {"cycle": int, "stages": [ {valid, pc, asm, detail[]} x5 ]} or None"""
        self.snapshot = snapshot
        self.update()

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.setRenderHint(QPainter.TextAntialiasing)
        w, h = self.width(), self.height()
        p.fillRect(self.rect(), QColor(LIGHTER_BG))

        ui = QFont(UI_FONT)
        ui.setPointSizeF(10.5)
        if not self.snapshot:
            p.setPen(QColor(MUTED))
            p.setFont(ui)
            p.drawText(self.rect(), Qt.AlignCenter,
                       "No pipeline data yet.\nPress Step, or enable “Save cycle snapshots” and Run.")
            return

        margin, band, gap = 14, 28, 24
        stages = self.snapshot.get("stages", [])
        event = self.snapshot.get("event", "")
        banner_h = 30 if event else 0
        n = max(len(stages), 1)
        card_w = (w - 2 * margin - gap * (n - 1)) / float(n)
        top = margin + 26
        card_h = max(110, h - top - margin - (banner_h + 6 if banner_h else 0))

        title = QFont(UI_FONT)
        title.setPointSizeF(11.5)
        title.setBold(True)
        p.setFont(title)
        p.setPen(QColor(TEXT_COLOR))
        who = self.snapshot.get("who", "")
        p.drawText(margin, margin + 16, "Cycle %s%s" % (self.snapshot.get("cycle", 0), ("   \u00b7   " + who) if who else ""))
        p.setFont(ui)
        p.setPen(QColor(MUTED))
        p.drawText(QRectF(0, margin - 2, w - margin, 22), Qt.AlignRight | Qt.AlignVCenter,
                   "Each card shows what the stage holds at the end of the cycle")

        name_font = QFont(UI_FONT)
        name_font.setPointSizeF(10.5)
        name_font.setBold(True)
        mono = QFont(MONO_FONT)
        mono.setPointSizeF(9.5)
        mono_bold = QFont(mono)
        mono_bold.setBold(True)
        mono_bold.setPointSizeF(10.5)
        small = QFont(UI_FONT)
        small.setPointSizeF(9.5)

        for i, st in enumerate(stages):
            x = margin + i * (card_w + gap)
            rect = QRectF(x, top, card_w, card_h)
            color = QColor(STAGE_COLORS[i % 5])
            valid = st.get("valid", False)

            path = QPainterPath()
            path.addRoundedRect(rect, 9, 9)
            p.fillPath(path, QColor(LIGHTEST_BG if valid else DARK_BG))
            pen = QPen(color if valid else QColor(BORDER), 1.4)
            if not valid:
                pen.setStyle(Qt.DashLine)
            p.setPen(pen)
            p.drawPath(path)

            p.save()
            p.setClipPath(path)
            p.fillRect(QRectF(x, top, card_w, band), color if valid else QColor(BORDER))
            p.restore()

            p.setFont(name_font)
            p.setPen(QColor("white") if valid else QColor(MUTED))
            p.drawText(QRectF(x + 10, top, card_w - 20, band), Qt.AlignVCenter | Qt.AlignLeft,
                       "%s  %s" % (self.NAMES[i], self.TITLES[i]))

            inner = int(card_w - 20)
            y = top + band + 10
            if not valid:
                p.setFont(small)
                p.setPen(QColor(MUTED))
                p.drawText(QRectF(x, top + band, card_w, card_h - band), Qt.AlignCenter, "bubble")
            else:
                p.setFont(mono)
                p.setPen(QColor(MUTED))
                fm = QFontMetrics(mono)
                p.drawText(int(x + 10), int(y + fm.ascent()),
                           fm.elidedText(st.get("pc_text", ""), Qt.ElideRight, inner))
                y += fm.height() + 4

                p.setFont(mono_bold)
                p.setPen(QColor(TEXT_COLOR))
                fm = QFontMetrics(mono_bold)
                p.drawText(int(x + 10), int(y + fm.ascent()),
                           fm.elidedText(st.get("asm", ""), Qt.ElideRight, inner))
                y += fm.height() + 6

                p.setFont(small)
                p.setPen(QColor(MUTED))
                fm = QFontMetrics(small)
                for line in st.get("detail", []):
                    if y + fm.height() > top + card_h - 4:
                        break
                    p.drawText(int(x + 10), int(y + fm.ascent()),
                               fm.elidedText(line, Qt.ElideRight, inner))
                    y += fm.height() + 2

            if i < n - 1:                                    # arrow to the next stage
                ay = top + band / 2.0
                p.setPen(QPen(QColor("#5a6579"), 1.6))
                x0, x1 = x + card_w + 5, x + card_w + gap - 5
                p.drawLine(int(x0), int(ay), int(x1), int(ay))
                p.drawLine(int(x1), int(ay), int(x1 - 5), int(ay - 4))
                p.drawLine(int(x1), int(ay), int(x1 - 5), int(ay + 4))

        if event:
            r = QRectF(margin, h - margin - banner_h, w - 2 * margin, banner_h)
            path = QPainterPath()
            path.addRoundedRect(r, 7, 7)
            p.fillPath(path, QColor("#3a2f14"))
            p.setPen(QPen(QColor("#e0a43a"), 1.2))
            p.drawPath(path)
            p.setFont(small)
            p.setPen(QColor("#f0c674"))
            fm = QFontMetrics(small)
            p.drawText(QRectF(r.x() + 12, r.y(), r.width() - 24, r.height()), Qt.AlignVCenter | Qt.AlignLeft,
                       fm.elidedText("\u26a1 " + event, Qt.ElideRight, int(r.width() - 24)))


class SimulatorGUI(QMainWindow):
    def __init__(self):
        super().__init__()
        init_fonts()
        vmview.configure(dict(bg=DARK_BG, panel=LIGHTER_BG, raised=LIGHTEST_BG, border=BORDER, text=TEXT_COLOR, muted=MUTED,
                              accent=ACCENT_COLOR, highlight=HIGHLIGHT_COLOR), UI_FONT, MONO_FONT)
        self.setWindowTitle("RISC-V Processor Simulator")
        self.resize(1440, 900)
        self.setMinimumSize(1000, 660)

        # Paths and run state first: widgets below refer to them.
        self.base_dir = os.path.abspath(os.path.dirname(__file__))
        executable_name = "simulator"
        if sys.platform == "win32":  # Add .exe extension on Windows
            executable_name += ".exe"
        self.executable_path = os.path.join(self.base_dir, executable_name)
        self.sim_thread = None
        self.current_step = 0
        self.step_program_finished = False
        self.program = {}                 # pc -> assembly text of the selected .mc file
        self.proc_programs = {}           # pid -> the same, for every process of the last launch
        self.vm_names = {}                # pid -> program name
        self._vm_loading = False

        # Data placeholders
        self.stats_data = {}
        self.register_data = {}
        self.data_memory = {}
        self.stack_memory = {}
        self.bp_data = []
        self.snapshots = []
        self.current_snapshot_index = 0

        self.apply_dark_theme()

        central = QWidget()
        self.setCentralWidget(central)
        self.main_layout = QVBoxLayout(central)
        self.main_layout.setContentsMargins(14, 12, 14, 8)
        self.main_layout.setSpacing(10)

        self.create_output_log()
        self.create_control_panel()

        # Left: options (scrolls).  Right: pipeline view / result tabs / log, stacked in a vertical splitter.
        self.main_splitter = GripSplitter(Qt.Horizontal)
        self.main_splitter.addWidget(self.create_options_panel())

        self.tabs = QTabWidget()
        self.tabs.setDocumentMode(False)
        pipeline_group = self.create_pipeline_visualizer()
        self.create_stats_tab()
        self.create_registers_tab()
        self.create_memory_tab()
        self.create_bp_tab()
        self.create_snapshots_tab()
        self.create_vm_tab()

        self.right_splitter = GripSplitter(Qt.Vertical)
        self.pipeline_group = pipeline_group
        self.right_splitter.addWidget(pipeline_group)
        self.right_splitter.addWidget(self.tabs)
        self.right_splitter.addWidget(self.log_group)
        self.right_splitter.setStretchFactor(0, 0)
        self.right_splitter.setStretchFactor(1, 1)
        self.right_splitter.setStretchFactor(2, 0)
        self.right_splitter.setSizes([310, 380, 150])

        self.main_splitter.addWidget(self.right_splitter)
        self.main_splitter.setStretchFactor(0, 0)
        self.main_splitter.setStretchFactor(1, 1)
        self.main_splitter.setSizes([300, 1100])
        self.main_layout.addWidget(self.main_splitter, 1)

        self.statusBar().showMessage("Ready")

        # Populate test files dropdown (also loads the program listing for the first file)
        self.populate_test_files()

    def set_status(self, text):
        self.statusBar().showMessage(text)

    def apply_dark_theme(self):
        """Apply the dark theme to the entire application"""
        qss = f"""
        QWidget {{
            background-color: {DARK_BG};
            color: {TEXT_COLOR};
            font-family: "{UI_FONT}";
            font-size: 10.5pt;
        }}
        QMainWindow, QDialog {{ background-color: {DARK_BG}; }}
        QLabel, QCheckBox, QRadioButton {{ background: transparent; }}
        QToolTip {{
            background-color: {LIGHTEST_BG}; color: {TEXT_COLOR};
            border: 1px solid {BORDER}; padding: 5px 8px;
        }}
        QStatusBar {{ background: {DARK_BG}; color: {MUTED}; border-top: 1px solid {BORDER}; }}
        QStatusBar::item {{ border: none; }}

        /* ---- toolbar ---- */
        #Toolbar {{
            background-color: {LIGHTER_BG}; border: 1px solid {BORDER}; border-radius: 10px;
        }}
        #AppTitle {{ font-size: 13.5pt; font-weight: 700; background: transparent; }}
        #AppSubtitle {{ color: {MUTED}; background: transparent; }}
        #Separator {{ background-color: {BORDER}; max-width: 1px; min-width: 1px; }}

        /* ---- groups ---- */
        QGroupBox {{
            background-color: {LIGHTER_BG}; border: 1px solid {BORDER}; border-radius: 10px;
            margin-top: 12px; padding: 18px 12px 12px 12px; font-weight: 600;
        }}
        QGroupBox::title {{
            subcontrol-origin: margin; subcontrol-position: top left;
            left: 14px; padding: 0 6px; color: {MUTED}; background-color: {DARK_BG};
        }}

        /* ---- buttons ---- */
        QPushButton {{
            background-color: {BUTTON_CONTROL}; color: {TEXT_COLOR}; border: 1px solid {BORDER};
            border-radius: 7px; padding: 7px 16px; font-weight: 600;
        }}
        QPushButton:hover {{ border-color: {ACCENT_COLOR}; background-color: #323a4e; }}
        QPushButton:pressed {{ background-color: #252b3a; }}
        QPushButton:disabled {{ background-color: {LIGHTER_BG}; color: #5b6475; border-color: {BORDER}; }}
        QPushButton[variant="primary"] {{ background-color: {BUTTON_RUN}; border-color: {BUTTON_RUN}; color: white; }}
        QPushButton[variant="primary"]:hover {{ background-color: {BUTTON_RUN_HOVER}; border-color: {BUTTON_RUN_HOVER}; }}
        QPushButton[variant="step"] {{ background-color: {BUTTON_STEP}; border-color: {BUTTON_STEP}; color: white; }}
        QPushButton[variant="step"]:hover {{ background-color: {BUTTON_STEP_HOVER}; border-color: {BUTTON_STEP_HOVER}; }}
        QPushButton[variant="primary"]:disabled, QPushButton[variant="step"]:disabled {{
            background-color: {LIGHTER_BG}; color: #5b6475; border-color: {BORDER};
        }}
        QPushButton[variant="ghost"] {{
            background-color: transparent; border: 1px solid transparent; color: {MUTED}; padding: 3px 10px;
        }}
        QPushButton[variant="ghost"]:hover {{ color: {TEXT_COLOR}; border-color: {BORDER}; }}
        QPushButton[variant="nav"] {{ padding: 6px 12px; }}

        /* ---- inputs ---- */
        QComboBox, QLineEdit {{
            background-color: {LIGHTEST_BG}; color: {TEXT_COLOR}; border: 1px solid {BORDER};
            border-radius: 7px; padding: 6px 10px; min-height: 22px;
        }}
        QComboBox:hover, QLineEdit:hover {{ border-color: #46506a; }}
        QComboBox:focus, QLineEdit:focus {{ border-color: {ACCENT_COLOR}; }}
        QLineEdit:disabled, QComboBox:disabled {{ color: #5b6475; background-color: {LIGHTER_BG}; }}
        QComboBox::drop-down {{ border: none; width: 24px; }}
        QComboBox QAbstractItemView {{
            background-color: {LIGHTEST_BG}; color: {TEXT_COLOR}; border: 1px solid {BORDER};
            selection-background-color: {ACCENT_COLOR}; selection-color: white; outline: 0; padding: 4px;
        }}

        QCheckBox, QRadioButton {{ spacing: 9px; padding: 3px 0; }}
        QCheckBox:disabled, QRadioButton:disabled {{ color: #5b6475; }}
        QCheckBox::indicator {{
            width: 16px; height: 16px; border: 1.5px solid #566176; border-radius: 4px; background: {LIGHTEST_BG};
        }}
        QCheckBox::indicator:hover {{ border-color: {ACCENT_COLOR}; }}
        QCheckBox::indicator:checked {{ background-color: {ACCENT_COLOR}; border-color: {ACCENT_COLOR}; }}
        QRadioButton::indicator {{
            width: 16px; height: 16px; border: 1.5px solid #566176; border-radius: 9px; background: {LIGHTEST_BG};
        }}
        QRadioButton::indicator:checked {{ background-color: {ACCENT_COLOR}; border-color: {ACCENT_COLOR}; }}

        /* ---- tabs ---- */
        QTabWidget::pane {{
            border: 1px solid {BORDER}; border-radius: 10px; background-color: {LIGHTER_BG}; top: -1px;
        }}
        QTabBar {{ background: transparent; }}
        QTabBar::tab {{
            background: transparent; color: {MUTED}; padding: 8px 20px; margin-right: 2px;
            border: none; border-bottom: 2px solid transparent; min-height: 20px;
        }}
        QTabBar::tab:selected {{ color: {TEXT_COLOR}; border-bottom: 2px solid {ACCENT_COLOR}; }}
        QTabBar::tab:hover:!selected {{ color: {TEXT_COLOR}; }}

        /* ---- tables ---- */
        QTableWidget {{
            background-color: {LIGHTER_BG}; alternate-background-color: #1d222b; color: {TEXT_COLOR};
            border: none; gridline-color: {BORDER}; selection-background-color: #2b4a85;
            selection-color: white; outline: 0;
        }}
        QTableWidget::item {{ padding: 3px 10px; border: none; }}
        QHeaderView {{ background: transparent; }}
        QHeaderView::section {{
            background-color: {LIGHTEST_BG}; color: {MUTED}; border: none;
            border-bottom: 1px solid {BORDER}; border-right: 1px solid {BORDER};
            padding: 7px 10px; font-weight: 600;
        }}
        QTableCornerButton::section {{ background-color: {LIGHTEST_BG}; border: none; }}

        QTextEdit {{
            background-color: {LIGHTER_BG}; color: #cfd5e0; border: 1px solid {BORDER};
            border-radius: 7px; padding: 6px; selection-background-color: #2b4a85;
        }}

        /* ---- stat cards ---- */
        #StatCard {{ background-color: {LIGHTEST_BG}; border: 1px solid {BORDER}; border-radius: 10px; }}
        #StatValue {{ font-size: 19pt; font-weight: 700; background: transparent; }}
        #StatCaption {{ color: {MUTED}; background: transparent; }}

        /* ---- slider / progress ---- */
        QSlider::groove:horizontal {{ height: 6px; background: {LIGHTEST_BG}; border-radius: 3px; }}
        QSlider::sub-page:horizontal {{ background: {ACCENT_COLOR}; border-radius: 3px; }}
        QSlider::handle:horizontal {{
            background: {TEXT_COLOR}; width: 16px; height: 16px; margin: -6px 0; border-radius: 8px;
        }}
        QSlider::handle:horizontal:hover {{ background: white; }}
        QSlider:disabled::sub-page:horizontal {{ background: #3a4254; }}
        QSlider::handle:horizontal:disabled {{ background: #4a5468; }}
        QProgressBar {{ border: none; background-color: {LIGHTEST_BG}; border-radius: 3px; max-height: 6px; }}
        QProgressBar::chunk {{ background-color: {ACCENT_COLOR}; border-radius: 3px; }}

        /* ---- scrollbars ---- */
        QScrollArea {{ border: none; background: transparent; }}
        QScrollBar:vertical {{ background: transparent; width: 11px; margin: 2px; }}
        QScrollBar::handle:vertical {{ background: #3a4254; min-height: 28px; border-radius: 4px; }}
        QScrollBar::handle:vertical:hover {{ background: #55607a; }}
        QScrollBar:horizontal {{ background: transparent; height: 11px; margin: 2px; }}
        QScrollBar::handle:horizontal {{ background: #3a4254; min-width: 28px; border-radius: 4px; }}
        QScrollBar::handle:horizontal:hover {{ background: #55607a; }}
        QScrollBar::add-line, QScrollBar::sub-line {{ width: 0; height: 0; background: none; }}
        QScrollBar::add-page, QScrollBar::sub-page {{ background: none; }}
        """
        self.setStyleSheet(qss)

    def create_output_log(self):
        """Create the output log (placed in the right-hand splitter)"""
        self.output_log = QTextEdit()
        self.output_log.setReadOnly(True)
        self.output_log.document().setMaximumBlockCount(5000)
        log_font = QFont(MONO_FONT)
        log_font.setPointSizeF(9.5)
        self.output_log.setFont(log_font)

        self.output_log.setContextMenuPolicy(Qt.CustomContextMenu)
        self.output_log.customContextMenuRequested.connect(self._log_menu)

        self.log_group = QGroupBox("Output Log")
        layout = QVBoxLayout(self.log_group)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.output_log, 1)
        self.log_group.setMinimumHeight(110)

    def _log_menu(self, pos):
        menu = self.output_log.createStandardContextMenu()
        menu.addSeparator()
        menu.addAction("Clear log", self.output_log.clear)
        menu.exec_(self.output_log.mapToGlobal(pos))

    def create_control_panel(self):
        """Create the toolbar: program selection on the left, actions on the right"""
        bar = QFrame()
        bar.setObjectName("Toolbar")
        layout = QHBoxLayout(bar)
        layout.setContentsMargins(16, 10, 16, 10)
        layout.setSpacing(10)

        title = QLabel("RISC-V Simulator")
        title.setObjectName("AppTitle")
        sep = QFrame()
        sep.setObjectName("Separator")
        sep.setFixedHeight(24)

        self.file_label = QLabel("Program")
        self.file_label.setObjectName("AppSubtitle")
        self.file_dropdown = QComboBox()
        self.file_dropdown.setMinimumWidth(220)
        self.file_dropdown.setToolTip("Machine-code (.mc) file to simulate")
        self.file_dropdown.currentTextChanged.connect(self.selection_changed)

        self.compile_button = QPushButton("Rebuild Simulator")
        self.compile_button.setToolTip("Recompile the C++ simulator (g++ -std=c++11)")
        self.compile_button.clicked.connect(self.compile_simulator)

        self.progress_bar = QProgressBar()
        self.progress_bar.setTextVisible(False)
        self.progress_bar.setMaximum(0)  # Indeterminate progress
        self.progress_bar.setMinimum(0)
        self.progress_bar.setFixedWidth(110)
        self.progress_bar.hide()

        self.clear_button = QPushButton("Reset")
        self.clear_button.setToolTip("Clear all results and start over (also restarts step-by-step execution)")
        self.clear_button.clicked.connect(self.reset_all)

        self.step_button = QPushButton("Step")
        self.step_button.setProperty("variant", "step")
        self.step_button.setToolTip("Execute one more clock cycle")
        self.step_button.clicked.connect(self.step_simulation)

        self.run_button = QPushButton("Run")
        self.run_button.setProperty("variant", "primary")
        self.run_button.setToolTip("Run the whole program to completion")
        self.run_button.clicked.connect(self.run_simulation)

        layout.addWidget(title)
        layout.addWidget(sep)
        layout.addWidget(self.file_label)
        layout.addWidget(self.file_dropdown)
        layout.addWidget(self.compile_button)
        layout.addStretch(1)
        layout.addWidget(self.progress_bar)
        layout.addWidget(self.clear_button)
        layout.addWidget(self.step_button)
        layout.addWidget(self.run_button)

        self.main_layout.addWidget(bar)

    def reset_all(self):
        """Clear everything on screen and on disk; the next Step starts a new run"""
        self.clear_results()
        self.reset_simulation_files()
        self.set_status("Ready")
        self.output_log.append("Reset: results cleared. The next Step starts a new run.")

    def create_options_panel(self):
        """Create the options sidebar (scrollable) and return its widget"""
        content = QWidget()
        col = QVBoxLayout(content)
        col.setContentsMargins(2, 2, 8, 2)
        col.setSpacing(10)

        def group(title):
            box = QGroupBox(title)
            lay = QVBoxLayout(box)
            lay.setSpacing(4)
            col.addWidget(box)
            return lay

        exec_lay = group("Processor")
        self.pipelining_checkbox = QCheckBox("Pipelined execution")
        self.pipelining_checkbox.setChecked(True)
        self.pipelining_checkbox.setToolTip("Off = run the single-cycle (non-pipelined) model")
        self.forwarding_checkbox = QCheckBox("Data forwarding")
        self.forwarding_checkbox.setChecked(True)
        self.forwarding_checkbox.setToolTip("Off = stall on every data hazard instead of forwarding")
        exec_lay.addWidget(self.pipelining_checkbox)
        exec_lay.addWidget(self.forwarding_checkbox)

        out_lay = group("Output")
        self.save_snapshots_checkbox = QCheckBox("Save cycle snapshots")
        self.save_snapshots_checkbox.setToolTip("Record every cycle so you can step back through the pipeline "
                                                "after a full Run (Step always records)")
        self.print_reg_checkbox = QCheckBox("Print registers each cycle")
        self.print_reg_checkbox.setToolTip("Print register values at each cycle")
        self.print_pipeline_checkbox = QCheckBox("Print pipeline registers")
        self.print_pipeline_checkbox.setToolTip("Print pipeline register values in the log")
        self.print_bp_checkbox = QCheckBox("Print branch predictor")
        self.print_bp_checkbox.setToolTip("Print branch predictor information")
        for cb in (self.save_snapshots_checkbox, self.print_reg_checkbox,
                   self.print_pipeline_checkbox, self.print_bp_checkbox):
            out_lay.addWidget(cb)

        trace_lay = group("Instruction trace")
        self.trace_inst_checkbox = QCheckBox("Trace one instruction")
        self.trace_inst_checkbox.setToolTip("Print the journey of a single instruction through the pipeline")
        self.trace_by_num_radio = QRadioButton("By number")
        self.trace_by_num_radio.setChecked(True)
        self.trace_inst_num_input = QLineEdit()
        self.trace_inst_num_input.setPlaceholderText("Instruction #")
        self.trace_by_pc_radio = QRadioButton("By PC")
        self.trace_pc_input = QLineEdit()
        self.trace_pc_input.setPlaceholderText("PC, e.g. 0x1c")
        trace_lay.addWidget(self.trace_inst_checkbox)
        trace_lay.addWidget(self.trace_by_num_radio)
        trace_lay.addWidget(self.trace_inst_num_input)
        trace_lay.addWidget(self.trace_by_pc_radio)
        trace_lay.addWidget(self.trace_pc_input)
        self.trace_by_num_radio.setEnabled(False)
        self.trace_by_pc_radio.setEnabled(False)
        self.trace_inst_num_input.setEnabled(False)
        self.trace_pc_input.setEnabled(False)

        # Connect trace checkbox to enable/disable trace inputs
        self.trace_inst_checkbox.stateChanged.connect(self.update_trace_inputs)
        self.trace_by_num_radio.toggled.connect(self.update_trace_inputs)
        self.trace_by_pc_radio.toggled.connect(self.update_trace_inputs)

        vm_box = QGroupBox("Virtual memory")
        vm_lay = QVBoxLayout(vm_box)
        vm_lay.setSpacing(6)
        self.vm_checkbox = QCheckBox("Enable virtual memory")
        self.vm_checkbox.setToolTip("Run the program in a virtual address space with demand paging, a TLB and page replacement.\n"
                                    "Off = the simulator behaves exactly as before.")
        vm_lay.addWidget(self.vm_checkbox)
        form = QFormLayout()
        form.setSpacing(6)
        form.setLabelAlignment(Qt.AlignLeft)
        self.vm_page_combo = QComboBox()
        self.vm_page_combo.addItems(["64", "128", "256", "512", "1024", "4096"])
        self.vm_page_combo.setCurrentText("256")
        self.vm_page_combo.setToolTip("Page size in bytes")
        self.vm_frames_spin = QSpinBox()
        self.vm_frames_spin.setRange(2, 4096)
        self.vm_frames_spin.setValue(8)
        self.vm_frames_spin.setToolTip("Physical frames shared by all processes (at least 2)")
        self.vm_tlb_spin = QSpinBox()
        self.vm_tlb_spin.setRange(0, 256)
        self.vm_tlb_spin.setValue(4)
        self.vm_tlb_spin.setToolTip("TLB entries (0 turns the TLB off)")
        self.vm_policy_combo = QComboBox()
        self.vm_policy_combo.addItems(["LRU", "FIFO", "Clock", "Optimal"])
        self.vm_policy_combo.setToolTip("Page replacement policy. Optimal pre-runs the program to learn the future.")
        self.vm_fault_spin = QSpinBox()
        self.vm_fault_spin.setRange(1, 100000)
        self.vm_fault_spin.setValue(200)
        self.vm_fault_spin.setSuffix(" cycles")
        self.vm_fault_spin.setToolTip("Time to service a page fault")
        self.vm_walk_spin = QSpinBox()
        self.vm_walk_spin.setRange(0, 10000)
        self.vm_walk_spin.setValue(10)
        self.vm_walk_spin.setSuffix(" cycles")
        self.vm_walk_spin.setToolTip("Page-table walk on a TLB miss")
        self.vm_quantum_spin = QSpinBox()
        self.vm_quantum_spin.setRange(1, 1000000)
        self.vm_quantum_spin.setValue(100)
        self.vm_quantum_spin.setSuffix(" instr.")
        self.vm_quantum_spin.setToolTip("Scheduling time slice when several processes run")
        for label, widget in (("Page size", self.vm_page_combo), ("Frames", self.vm_frames_spin), ("TLB entries", self.vm_tlb_spin),
                              ("Replacement", self.vm_policy_combo), ("Fault latency", self.vm_fault_spin),
                              ("TLB miss", self.vm_walk_spin), ("Time slice", self.vm_quantum_spin)):
            form.addRow(label, widget)
        vm_lay.addLayout(form)
        vm_lay.addWidget(QLabel("Also run as separate processes:"))
        self.vm_procs_list = QListWidget()
        self.vm_procs_list.setMaximumHeight(110)
        self.vm_procs_list.setToolTip("Tick programs to run alongside the selected one. Each gets its own address space.")
        vm_lay.addWidget(self.vm_procs_list)
        self.vm_checkbox.toggled.connect(self.update_vm_controls)
        self.vm_widgets = [self.vm_page_combo, self.vm_frames_spin, self.vm_tlb_spin, self.vm_policy_combo, self.vm_fault_spin,
                           self.vm_walk_spin, self.vm_quantum_spin, self.vm_procs_list]
        col.addWidget(vm_box)
        self.update_vm_controls(False)

        col.addStretch(1)

        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.NoFrame)
        scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        scroll.setMinimumWidth(240)
        scroll.setWidget(content)
        return scroll

    def update_trace_inputs(self):
        """Update the enabled state of trace input fields based on checkbox state"""
        trace_enabled = self.trace_inst_checkbox.isChecked()
        self.trace_by_num_radio.setEnabled(trace_enabled)
        self.trace_by_pc_radio.setEnabled(trace_enabled)
        
        # Enable the appropriate input based on radio button selection
        self.trace_inst_num_input.setEnabled(trace_enabled and self.trace_by_num_radio.isChecked())
        self.trace_pc_input.setEnabled(trace_enabled and self.trace_by_pc_radio.isChecked())
        
        # Log the change to help with debugging
        if trace_enabled:
            if self.trace_by_num_radio.isChecked():
                self.output_log.append("Tracing by instruction number enabled")
            else:
                self.output_log.append("Tracing by PC address enabled")
        else:
            self.output_log.append("Instruction tracing disabled")
    
    def create_pipeline_visualizer(self):
        """Create the pipeline visualization group (with cycle navigation) and return it"""
        group = QGroupBox("Pipeline")
        layout = QVBoxLayout(group)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(8)

        self.pipeline_visualizer = PipelineVisualizerWidget()

        nav = QHBoxLayout()
        nav.setSpacing(6)
        self.first_button = QPushButton("⏮")
        self.prev_button = QPushButton("◀  Previous")
        self.next_button = QPushButton("Next  ▶")
        self.last_button = QPushButton("⏭")
        for btn, tip in ((self.first_button, "First cycle"), (self.prev_button, "Previous cycle"),
                         (self.next_button, "Next cycle"), (self.last_button, "Latest cycle")):
            btn.setProperty("variant", "nav")
            btn.setToolTip(tip)
            btn.setEnabled(False)
        self.first_button.clicked.connect(lambda: self.cycle_slider.setValue(0))
        self.prev_button.clicked.connect(self.prev_snapshot)
        self.next_button.clicked.connect(self.next_snapshot)
        self.last_button.clicked.connect(lambda: self.cycle_slider.setValue(self.cycle_slider.maximum()))

        self.cycle_slider = QSlider(Qt.Horizontal)
        self.cycle_slider.setMinimum(0)
        self.cycle_slider.setMaximum(0)
        self.cycle_slider.setEnabled(False)
        self.cycle_slider.valueChanged.connect(self.slider_change_snapshot)

        self.cycle_label = QLabel("No snapshots")
        self.cycle_label.setMinimumWidth(170)
        self.cycle_label.setAlignment(Qt.AlignRight | Qt.AlignVCenter)

        nav.addWidget(self.first_button)
        nav.addWidget(self.prev_button)
        nav.addWidget(self.cycle_slider, 1)
        nav.addWidget(self.next_button)
        nav.addWidget(self.last_button)
        nav.addWidget(self.cycle_label)

        # The visualizer scrolls sideways if the pane is dragged narrower than its natural width.
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.NoFrame)
        scroll.setWidget(self.pipeline_visualizer)

        layout.addWidget(scroll, 1)
        layout.addLayout(nav)
        group.setMinimumHeight(250)
        return group

    def slider_change_snapshot(self, value):
        """Handle slider value change (also reached from the Previous / Next / First / Last buttons)"""
        if 0 <= value < len(self.snapshots):
            self.current_snapshot_index = value
            self.update_snapshot_display()

    def prev_snapshot(self):
        """Go to previous snapshot"""
        self.cycle_slider.setValue(max(self.cycle_slider.value() - 1, 0))

    def next_snapshot(self):
        """Go to next snapshot"""
        self.cycle_slider.setValue(min(self.cycle_slider.value() + 1, self.cycle_slider.maximum()))

    def update_snapshot_display(self):
        """Update all views to reflect the current snapshot"""
        if not self.snapshots:
            return

        n = len(self.snapshots)
        idx = self.current_snapshot_index
        snapshot = self.snapshots[idx]

        self.cycle_label.setText(f"Cycle {snapshot.get('clockCycles', 0)}   ({idx + 1} of {n})")
        self.pipeline_visualizer.setSnapshot(self.convert_snapshot_for_visualizer(snapshot))
        self.snapshot_table.setRowCount(0)
        self.populate_snapshot_table(snapshot)

        self.first_button.setEnabled(idx > 0)
        self.prev_button.setEnabled(idx > 0)
        self.next_button.setEnabled(idx < n - 1)
        self.last_button.setEnabled(idx < n - 1)

        # Print pipeline register values to the output log if the option is enabled
        if self.print_pipeline_checkbox.isChecked():
            self.output_log.append(f"--- Pipeline registers at cycle {snapshot.get('clockCycles', 0)} ---")
            for label, key, fields in (("IF/ID", "if_id", ("pc", "instruction")),
                                       ("ID/EX", "id_ex", ("pc", "instType", "subType")),
                                       ("EX/MEM", "ex_mem", ("pc", "aluResult")),
                                       ("MEM/WB", "mem_wb", ("pc", "memData"))):
                reg = snapshot.get(key, {})
                if reg.get("valid", False):
                    shown = ", ".join(f"{f}={reg[f]}" for f in fields if f in reg)
                    self.output_log.append(f"{label}: {shown}")
                else:
                    self.output_log.append(f"{label}: <bubble>")

    def populate_snapshot_table(self, snapshot):
        """Fill the snapshot table: one block of rows per pipeline stage"""
        def hexs(v):
            return f"0x{v:08x}" if isinstance(v, int) else str(v)

        def add_row(stage, prop, value, stage_idx=None):
            row = self.snapshot_table.rowCount()
            self.snapshot_table.insertRow(row)
            stage_item = QTableWidgetItem(stage)
            if stage_idx is not None:
                stage_item.setForeground(QBrush(QColor(STAGE_COLORS[stage_idx])))
                f = stage_item.font()
                f.setBold(True)
                stage_item.setFont(f)
            self.snapshot_table.setItem(row, 0, stage_item)
            self.snapshot_table.setItem(row, 1, QTableWidgetItem(prop))
            self.snapshot_table.setItem(row, 2, QTableWidgetItem(str(value)))

        add_row("Cycle", "Clock cycle", snapshot.get("clockCycles", 0))

        def block(idx, name, reg, extra):
            if not reg.get("valid", False):
                add_row(name, "State", "bubble", idx)
                return
            pc = reg.get("pc", 0)
            add_row(name, "PC", hexs(pc), idx)
            asm = self.program_of(snapshot).get(pc) if isinstance(pc, int) else None
            if asm:
                add_row(name, "Instruction", asm, idx)
            for prop, value in extra(reg):
                add_row(name, prop, value, idx)

        block(0, "IF", snapshot.get("if_id", {}),
              lambda r: [("Encoding", hexs(r["instruction"]))] if "instruction" in r else [])
        block(1, "ID", snapshot.get("id_ex", {}),
              lambda r: [("Type", f"{r.get('instType', '')}-type {r.get('subType', '')}"),
                         ("Registers", f"rd {r.get('rd', '')}, rs1 {r.get('rs1', '')}, rs2 {r.get('rs2', '')}")])
        block(2, "EX", snapshot.get("ex_mem", {}),
              lambda r: [("Type", f"{r.get('instType', '')}-type {r.get('subType', '')}"),
                         ("ALU result", f"{r.get('aluResult', 0)}")])
        block(3, "MEM", snapshot.get("mem_wb", {}),
              lambda r: [("Type", f"{r.get('instType', '')}-type {r.get('subType', '')}")]
              + ([("Loaded data", r["memData"])] if "memData" in r else []))
        wb = {"valid": snapshot.get("wb_valid", False), "pc": snapshot.get("wb_pc", 0)}
        block(4, "WB", wb,
              lambda r: [("Register write",
                          f"x{snapshot['wb_reg']} ← {snapshot['wb_result']}" if "wb_reg" in snapshot
                          else "none")])

    def convert_snapshot_for_visualizer(self, snapshot):
        """Turn a parsed snapshot into what the visualizer draws: five stage cards"""
        def pc_text(pc):
            return f"PC 0x{pc:04x}" if isinstance(pc, int) else f"PC {pc}"

        special = {"fault": "\u26a0 fetch fault", "illegal": "\u26a0 illegal instr.", "exit": "end of program", "ecall": "ecall"}
        listing = self.program_of(snapshot)

        def card(reg, asm_pc_key="pc", extra=None, encoding=None):
            valid = reg.get("valid", False)
            pc = reg.get(asm_pc_key, 0)
            asm = special.get(reg.get("subType", "")) or (listing.get(pc) if isinstance(pc, int) else None)
            if encoding == 0:                      # an all-zero word is never an instruction: the fetch faulted
                asm = special["fault"]
            if not asm:
                asm = f"0x{encoding:08x}" if isinstance(encoding, int) else "?"
            return {"valid": valid, "pc_text": pc_text(pc), "asm": asm, "detail": extra(reg) if (extra and valid) else []}

        def kind(r):
            return f"{r.get('instType', '')}-type · {r.get('subType', '')}"

        if_id = snapshot.get("if_id", {})
        id_ex = snapshot.get("id_ex", {})
        ex_mem = snapshot.get("ex_mem", {})
        mem_wb = snapshot.get("mem_wb", {})
        wb = {"valid": snapshot.get("wb_valid", False), "pc": snapshot.get("wb_pc", 0)}

        def wb_detail(_):
            if "wb_reg" in snapshot:
                return [f"x{snapshot['wb_reg']} ← {snapshot['wb_result']}"]
            return ["no register write"]

        stages = [
            card(if_id, encoding=if_id.get("instruction"),
                 extra=lambda r: [f"0x{r['instruction']:08x}"] if isinstance(r.get("instruction"), int) else []),
            card(id_ex, extra=lambda r: [kind(r), f"rd {r.get('rd', '')} · rs {r.get('rs1', '')}, {r.get('rs2', '')}"]),
            card(ex_mem, extra=lambda r: [kind(r), f"ALU = {r.get('aluResult', 0)}"]),
            card(mem_wb, extra=lambda r: [kind(r)] + ([f"loaded {r['memData']}"] if "memData" in r else [])),
            card(wb, extra=wb_detail),
        ]
        pid = snapshot.get("pid", 0)
        who = ("pid %d (%s)" % (pid, self.vm_names.get(pid, "?"))) if pid else ""
        return {"cycle": snapshot.get("clockCycles", 0), "stages": stages, "event": snapshot.get("event", ""), "who": who}

    def create_snapshots_tab(self):
        """Create the tab for viewing pipeline snapshots"""
        snapshots_tab = QWidget()
        snapshots_layout = QVBoxLayout(snapshots_tab)
        snapshots_layout.setContentsMargins(10, 10, 10, 10)
        snapshots_layout.setSpacing(10)
        
        # Table for displaying snapshot properties
        self.snapshot_table = QTableWidget()
        self.snapshot_table.setColumnCount(2)
        self.snapshot_table.setHorizontalHeaderLabels(["Property", "Value"])
        self.snapshot_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeToContents)
        self.snapshot_table.horizontalHeader().setSectionResizeMode(1, QHeaderView.Stretch)
        self.snapshot_table.setStyleSheet(f"""
            QTableWidget {{
                background-color: {LIGHTEST_BG};
                color: {TEXT_COLOR};
                gridline-color: #555555;
                border: 1px solid #444444;
                border-radius: 8px;
            }}
            QTableWidget::item {{
                padding: 4px;
            }}
            QTableWidget::item:selected {{
                background-color: {ACCENT_COLOR};
                color: white;
            }}
        """)
        
        # Button to view raw log file
        self.view_log_button = QPushButton("View Raw Log File")
        self.view_log_button.clicked.connect(self.view_raw_log_file)
        self.view_log_button.setStyleSheet(f"background-color: {BUTTON_CONTROL}; border-radius: 8px;")
        
        snapshots_layout.addWidget(self.snapshot_table)
        snapshots_layout.addWidget(self.view_log_button)
        
        self.tabs.addTab(snapshots_tab, "Pipeline Snapshots")
    
    def view_raw_log_file(self):
        """Display the raw content of cycle_snapshots.log in a dialog"""
        log_path = os.path.join(self.base_dir, "cycle_snapshots.log")
        
        if not os.path.exists(log_path):
            QMessageBox.information(self, "File Not Found", "cycle_snapshots.log file not found")
            return
            
        try:
            with open(log_path, 'r') as f:
                content = f.read()
                
            # Create a custom dialog with a text edit to display the content
            dialog = QDialog(self)
            dialog.setWindowTitle("cycle_snapshots.log Contents")
            dialog.resize(820, 560)
            
            layout = QVBoxLayout(dialog)
            
            text_edit = QTextEdit()
            text_edit.setReadOnly(True)
            text_edit.setPlainText(content)
            text_edit.setLineWrapMode(QTextEdit.NoWrap)
            raw_font = QFont(MONO_FONT)
            raw_font.setPointSizeF(9.5)
            text_edit.setFont(raw_font)
            
            layout.addWidget(text_edit)
            
            # Add a close button
            close_button = QPushButton("Close")
            close_button.clicked.connect(dialog.accept)
            layout.addWidget(close_button)
            
            dialog.exec_()
        except Exception as e:
            QMessageBox.critical(self, "Error", f"Error reading log file: {str(e)}")
    
    def populate_test_files(self):
        """Find and populate test files in the dropdown"""
        test_dir = self.base_dir

        if os.path.exists(test_dir):
            test_files = [f for f in os.listdir(test_dir) if f.endswith(".mc")]
            self.file_dropdown.addItems(test_files)
            for name in test_files:
                item = QListWidgetItem(name)
                item.setFlags(item.flags() | Qt.ItemIsUserCheckable)
                item.setCheckState(Qt.Unchecked)
                self.vm_procs_list.addItem(item)
        else:
            self.output_log.append("Warning: Base directory not found.")
    
    def compile_simulator(self):
        """Compile the C++ simulator"""
        self.output_log.clear()
        self.output_log.append("Compiling simulator...")
        self.progress_bar.show()
        
        try:
            # Custom compile command as specified by user
            cmd = ["g++", "-o", "simulator", "trueOrignal.cpp", "nonPipelined.cpp", "vmm.cpp", "vmhost.cpp", "-std=c++11"]
            
            self.output_log.append(f"Running command: {' '.join(cmd)}")
            process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                       cwd=self.base_dir)
            stdout, stderr = process.communicate()
            
            if process.returncode == 0:
                self.output_log.append("Compilation successful!")
                # Update executable path to match output name
                self.executable_path = os.path.join(self.base_dir, "simulator")
                if sys.platform == "win32":
                    self.executable_path += ".exe"
            else:
                self.output_log.append(f"Compilation failed: {stderr}")
                QMessageBox.critical(self, "Compilation Error", f"Failed to compile simulator:\n{stderr}")
        except Exception as e:
            self.output_log.append(f"Error during compilation: {str(e)}")
            QMessageBox.critical(self, "Compilation Error", f"An error occurred during compilation:\n{str(e)}")
        
        self.progress_bar.hide()
    
    def run_simulation(self):
        """Run the simulator with the selected test file"""
        # Check if executable exists
        if not os.path.exists(self.executable_path):
            reply = QMessageBox.question(self, "Compile First",
                                      "The simulator hasn't been compiled yet. Compile now?",
                                      QMessageBox.Yes | QMessageBox.No,
                                      QMessageBox.Yes)
            if reply == QMessageBox.Yes:
                self.compile_simulator()
            else:
                return

        if not os.path.exists(self.executable_path):
            QMessageBox.critical(self, "Error", "Could not find simulator executable.")
            return

        # Get selected test file
        if self.file_dropdown.count() == 0:
            QMessageBox.critical(self, "Error", "No test files available.")
            return

        selected_file = self.file_dropdown.currentText()
        input_path = os.path.join(self.base_dir, selected_file)

        if not os.path.exists(input_path):
            QMessageBox.critical(self, "Error", f"Test file not found: {input_path}")
            return

        # Clear previous results (displayed and on disk), and abandon any step-by-step run
        self.clear_results()
        self.reset_simulation_files()
        self.output_log.append(f"Running simulation with input file: {selected_file}")
        self.set_status(f"Running {selected_file}...")
        
        # Clear any existing cycle_snapshots.log file to avoid confusion with old data
        snapshots_path = os.path.join(self.base_dir, "cycle_snapshots.log")
        try:
            if os.path.exists(snapshots_path):
                os.remove(snapshots_path)
                self.output_log.append("Removed old cycle_snapshots.log file")
        except Exception as e:
            self.output_log.append(f"Warning: Could not remove old log file: {str(e)}")
        
        self.progress_bar.show()
        
        # Get trace instruction parameters
        trace_inst_num = None
        trace_inst_pc = None
        
        if self.trace_inst_checkbox.isChecked():
            if self.trace_by_num_radio.isChecked() and self.trace_inst_num_input.text():
                try:
                    trace_inst_num = int(self.trace_inst_num_input.text())
                    self.output_log.append(f"Will trace instruction #{trace_inst_num}")
                except ValueError:
                    self.output_log.append(f"Warning: Invalid instruction number: {self.trace_inst_num_input.text()}")
            elif self.trace_by_pc_radio.isChecked() and self.trace_pc_input.text():
                try:
                    # Try to parse as hex or decimal
                    if self.trace_pc_input.text().startswith("0x"):
                        trace_inst_pc = int(self.trace_pc_input.text(), 16)
                    else:
                        trace_inst_pc = int(self.trace_pc_input.text())
                    self.output_log.append(f"Will trace instructions at PC {hex(trace_inst_pc)}")
                except ValueError:
                    self.output_log.append(f"Warning: Invalid PC value: {self.trace_pc_input.text()}")
            else:
                self.output_log.append("Warning: Trace is enabled but no value is specified")
        
        # Log the state of the pipeline print checkbox
        pipeline_print = self.print_pipeline_checkbox.isChecked()
        self.output_log.append(f"Print Pipeline Registers: {'Enabled' if pipeline_print else 'Disabled'}")
        
        # Run simulation in a separate thread
        self.sim_thread = SimulatorThread(
            self.executable_path, 
            input_path, 
            pipelining=self.pipelining_checkbox.isChecked(),
            forwarding=self.forwarding_checkbox.isChecked(),
            print_reg_each_cycle=self.print_reg_checkbox.isChecked(),
            print_pipeline_reg=pipeline_print,  # Explicitly capture this value
            print_bp_info=self.print_bp_checkbox.isChecked(),
            save_snapshots=self.save_snapshots_checkbox.isChecked(),
            trace_inst=self.trace_inst_checkbox.isChecked(),
            trace_inst_num=trace_inst_num,
            trace_inst_pc=trace_inst_pc,
            step_mode=False,  # Run Simulation is always a full continuous run; use the Step button to step
            single_step=False
        )
        self.sim_thread.extra_args = self.vm_launch_args()
        self.sim_thread.progress.connect(self.update_simulation_progress)
        self.sim_thread.finished.connect(self.simulation_finished)
        self.sim_thread.start()
    
    def update_simulation_progress(self, output):
        """Update the output log with simulation progress"""
        self.output_log.append(output)
        if "Program finished" in output:
            self.step_program_finished = True
        # Auto-scroll to bottom
        scrollbar = self.output_log.verticalScrollBar()
        scrollbar.setValue(scrollbar.maximum())
    
    def simulation_finished(self, success, message):
        """Handle simulation completion"""
        self.progress_bar.hide()
        self.output_log.append(message)
        self.set_status("Finished" if success else "Simulation failed")
        
        if success:
            # Load the results
            self.load_results(self.base_dir)
            
            # Load snapshots if available
            if self.save_snapshots_checkbox.isChecked():
                self.load_snapshots()
                
            # Check for cycle_snapshots.log even if save_snapshots is not checked
            elif os.path.exists(os.path.join(self.base_dir, "cycle_snapshots.log")):
                self.output_log.append("Found cycle_snapshots.log, loading snapshots...")
                self.load_snapshots()
    
    def load_snapshots(self, select_last=False):
        """Load snapshots from cycle_snapshots.log. select_last=True jumps to the newest cycle (used while stepping)."""
        snapshots_path = os.path.join(self.base_dir, "cycle_snapshots.log")
        if not os.path.exists(snapshots_path):
            self.output_log.append("No cycle_snapshots.log file found.")
            return
        try:
            with open(snapshots_path, 'r') as f:
                snapshots = parse_snapshots(f.read())
        except Exception as e:
            self.output_log.append(f"Error loading snapshots: {str(e)}")
            return

        if not snapshots:
            self.output_log.append("No snapshots were parsed from the file.")
            return

        # Keep the user's place if they are looking at an older cycle while new ones arrive.
        keep = (not select_last and len(snapshots) == len(self.snapshots))
        index = self.current_snapshot_index if keep else (len(snapshots) - 1 if select_last else 0)
        self.snapshots = snapshots
        self.cycle_slider.blockSignals(True)
        self.cycle_slider.setRange(0, len(snapshots) - 1)
        self.cycle_slider.setValue(index)
        self.cycle_slider.blockSignals(False)
        self.cycle_slider.setEnabled(len(snapshots) > 1)
        self.current_snapshot_index = index
        self.update_snapshot_display()
        self.output_log.append(f"Loaded {len(snapshots)} cycle snapshot(s).")

    def reset_simulation_files(self):
        """Delete the simulator's saved state and previous outputs so nothing stale can be shown or resumed."""
        self.current_step = 0
        names = ["sim_state.dat", "stats.out", "register.mem", "D_Memory.mem", "stack_mem.mem", "BP_info.txt",
                 "cycle_snapshots.log", "vm_stats.out", "vm_pagetable.txt", "vm_frames.txt", "vm_tlb.txt",
                 "vm_trace.log", "vm_console.log", "vm_timeline.txt", "vm_step.dat"]
        for pattern in ("register_p*.mem", "D_Memory_p*.mem", "stack_mem_p*.mem"):
            names += [os.path.basename(p) for p in glob.glob(os.path.join(self.base_dir, pattern))]
        for name in names:
            path = os.path.join(self.base_dir, name)
            try:
                if os.path.exists(path):
                    os.remove(path)
            except OSError as e:
                self.output_log.append(f"Warning: could not remove {name}: {e}")

    # ------------------------------------------------------------------ virtual memory
    POLICY_KEYS = {"LRU": "lru", "FIFO": "fifo", "Clock": "clock", "Optimal": "opt"}

    def update_vm_controls(self, enabled):
        for w in self.vm_widgets:
            w.setEnabled(bool(enabled))

    def vm_launch_args(self):
        """Command-line arguments for the virtual memory options, and the list of per-process programs."""
        selected = self.file_dropdown.currentText()
        self.proc_programs = {1: self.program}
        self.vm_names = {1: selected}
        if not self.vm_checkbox.isChecked():
            return []
        args = ["--vm",
                "--vm-page-size", self.vm_page_combo.currentText(),
                "--vm-frames", str(self.vm_frames_spin.value()),
                "--vm-tlb", str(self.vm_tlb_spin.value()),
                "--vm-policy", self.POLICY_KEYS[self.vm_policy_combo.currentText()],
                "--vm-fault-cycles", str(self.vm_fault_spin.value()),
                "--vm-walk-cycles", str(self.vm_walk_spin.value()),
                "--vm-quantum", str(self.vm_quantum_spin.value()), "--vm-log"]
        pid = 1
        for i in range(self.vm_procs_list.count()):
            item = self.vm_procs_list.item(i)
            if item.checkState() == Qt.Checked:
                pid += 1
                path = os.path.join(self.base_dir, item.text())
                args += ["--input", path]
                self.proc_programs[pid] = self.read_listing(path)
                self.vm_names[pid] = item.text()
        return args

    def create_vm_tab(self):
        """Virtual memory: a visual memory map with playback, charts, tables and logs (see vmview.py)"""
        page = QWidget()
        lay = QVBoxLayout(page)
        lay.setContentsMargins(10, 10, 10, 10)
        lay.setSpacing(10)

        self.vm_cards = {}
        row = QHBoxLayout()
        row.setSpacing(10)
        for key, caption in (("Page Faults", "Page faults"), ("Page Fault Rate", "Fault rate"), ("TLB Hit Rate", "TLB hit rate"),
                             ("Page Evictions", "Evictions"), ("Dirty Page Writebacks", "Write-backs"),
                             ("Memory Utilization", "Memory in use")):
            card = StatCard(caption)
            self.vm_cards[key] = card
            row.addWidget(card, 1)
        lay.addLayout(row)

        proc_row = QHBoxLayout()
        proc_row.addWidget(QLabel("Registers and memory tabs show:"))
        self.vm_proc_combo = QComboBox()
        self.vm_proc_combo.setMinimumWidth(240)
        self.vm_proc_combo.currentIndexChanged.connect(self.vm_process_selected)
        proc_row.addWidget(self.vm_proc_combo)
        proc_row.addStretch(1)
        self.vm_hint = QLabel("Enable virtual memory in the options panel, then Run or Step.")
        self.vm_hint.setWordWrap(False)
        self.vm_hint.setStyleSheet(f"color: {MUTED};")
        proc_row.addWidget(self.vm_hint)
        guide = QPushButton("\u24D8  Guide")
        guide.setToolTip("How to read this tab, with explanations of virtual memory, the policies and every view (F1)")
        guide.clicked.connect(self.show_vm_guide)
        proc_row.addWidget(guide)
        QShortcut(QKeySequence("F1"), self, activated=self.show_vm_guide)
        lay.addLayout(proc_row)

        self.vm_dash = vmview.VmDashboard()
        self.vm_dash.stateChanged.connect(self.vm_cursor_changed)
        self.vm_tabs = self.vm_dash.tabs

        # tables (state at the end of the run)
        self.vm_pt_table = self.make_table(["PID", "VPN", "Virtual address", "Region", "Valid", "Present", "Frame", "Perm", "Dirty", "Ref"],
                                           widths=[50, 110, 140, 90, 60, 80, 60, 60, 60])
        self.vm_frame_table = self.make_table(["Frame", "State", "PID", "VPN", "Loaded #", "Last use"], widths=[70, 90, 60, 100, 90])
        self.vm_tlb_table = self.make_table(["Entry", "Valid", "PID", "VPN", "Frame"], widths=[70, 70, 60, 110])
        self.vm_proc_table = self.make_table(["PID", "Program", "State", "Resident", "Accesses", "Faults", "TLB hit", "Evicted", "Instructions"],
                                             widths=[50, 150, 260, 80, 90, 70, 80, 80], mono=False)
        self.vm_stats_table = self.make_table(["Statistic", "Value"], widths=[260], mono=False)
        mono = QFont(MONO_FONT)
        mono.setPointSizeF(9.5)
        self.vm_events = QTextEdit()
        self.vm_events.setReadOnly(True)
        self.vm_events.setFont(mono)
        self.vm_events.setLineWrapMode(QTextEdit.NoWrap)
        self.vm_events.setToolTip("Double-click a line to jump the Memory Map to that moment")
        self.vm_events.mouseDoubleClickEvent = self.vm_event_clicked
        self.vm_console = QTextEdit()
        self.vm_console.setReadOnly(True)
        self.vm_console.setFont(mono)

        tables = QTabWidget()
        self.vm_resident_only = QCheckBox("Page tables: resident pages only")
        self.vm_resident_only.setChecked(True)
        self.vm_resident_only.setToolTip("Hide pages that are mapped but not in a frame (most of the stack, for example)")
        self.vm_resident_only.toggled.connect(self.refresh_vm_page_table)
        pt_page, pt_lay = self._wrap(self.vm_pt_table, (6, 6, 6, 6))
        pt_lay.insertWidget(0, self.vm_resident_only)
        tables.addTab(pt_page, "Page tables")
        for widget, title in ((self.vm_frame_table, "Physical frames"), (self.vm_tlb_table, "TLB"), (self.vm_proc_table, "Processes"),
                              (self.vm_stats_table, "All statistics")):
            tables.addTab(self._wrap(widget, (6, 6, 6, 6))[0], title)
        note = QLabel("Tables show the state at the end of the run. Use the Memory Map to see any earlier moment.")
        note.setStyleSheet(f"color: {MUTED};")
        tables_page = QWidget()
        tl = QVBoxLayout(tables_page)
        tl.setContentsMargins(0, 6, 0, 0)
        tl.addWidget(note)
        tl.addWidget(tables, 1)
        self.vm_dash.tabs.addTab(tables_page, "Tables")

        logs = GripSplitter(Qt.Horizontal)
        for widget, title in ((self.vm_events, "Kernel events"), (self.vm_console, "Program output")):
            box = QWidget()
            bl = QVBoxLayout(box)
            bl.setContentsMargins(0, 6, 0, 0)
            bl.addWidget(QLabel(title))
            bl.addWidget(widget, 1)
            logs.addWidget(box)
        logs.setStretchFactor(0, 3)
        logs.setStretchFactor(1, 2)
        self.vm_dash.tabs.addTab(logs, "Logs")

        lay.addWidget(self.vm_dash, 1)
        self.tabs.addTab(page, "Virtual Memory")
        self.vm_page = page
        self._saved_sizes = None
        self.tabs.currentChanged.connect(self.make_room_for_vm)

    def make_room_for_vm(self, index):
        """The memory map needs room: shrink the pipeline and log panels while the Virtual Memory tab is open."""
        if self.tabs.widget(index) is self.vm_page:
            if self._saved_sizes is None:
                self._saved_sizes = (self.right_splitter.sizes(), self.pipeline_group.minimumHeight(), self.log_group.minimumHeight())
                total = sum(self._saved_sizes[0])
                self.pipeline_group.setMinimumHeight(60)
                self.log_group.setMinimumHeight(60)
                self.right_splitter.setSizes([60, total - 130, 70])
        elif self._saved_sizes is not None:
            sizes, pmin, lmin = self._saved_sizes
            self.pipeline_group.setMinimumHeight(pmin)
            self.log_group.setMinimumHeight(lmin)
            self.right_splitter.setSizes(sizes)
            self._saved_sizes = None

    def show_vm_guide(self):
        vmview.GuideDialog(self).exec_()

    def vm_cursor_changed(self, s):
        """The Memory Map cursor moved: the headline cards show the totals up to that point."""
        self.vm_cards["Page Faults"].setValue("{:,}".format(s["faults"]))
        self.vm_cards["Page Fault Rate"].setValue("%.2f%%" % s["fault_rate"])
        self.vm_cards["TLB Hit Rate"].setValue("—" if s["tlb_rate"] is None else "%.2f%%" % s["tlb_rate"])
        self.vm_cards["Page Evictions"].setValue("{:,}".format(s["evictions"]))
        self.vm_cards["Dirty Page Writebacks"].setValue("{:,}".format(s["writebacks"]))
        self.vm_cards["Memory Utilization"].setValue("%.1f%%" % s["memory"])
        self.vm_cards["Memory Utilization"].caption.setText("Memory in use (%d of %d frames)" % (s["used"], s["frames"]))

    def vm_event_clicked(self, event):
        """Double-click in the kernel log: show the machine at that moment"""
        QTextEdit.mouseDoubleClickEvent(self.vm_events, event)
        line = self.vm_events.textCursor().block().text()
        m = re.match(r"\[t=(\d+)\]", line)
        if m and self.vm_dash.has_data():
            self.vm_dash.seek_time(int(m.group(1)))
            self.vm_dash.tabs.setCurrentIndex(0)

    def clear_vm_results(self):
        if not hasattr(self, "vm_cards"):
            return
        for card in self.vm_cards.values():
            card.setValue("—")
        self._pt_rows = []
        for t in (self.vm_pt_table, self.vm_frame_table, self.vm_tlb_table, self.vm_proc_table, self.vm_stats_table):
            t.setRowCount(0)
        self.vm_events.clear()
        self.vm_console.clear()
        self.vm_dash.clear()
        self._vm_loading = True
        self.vm_proc_combo.clear()
        self._vm_loading = False
        self.vm_hint.show()

    def _fill(self, table, rows, colour_column=None):
        table.setRowCount(0)
        for values in rows:
            r = table.rowCount()
            table.insertRow(r)
            for c, v in enumerate(values):
                item = QTableWidgetItem(str(v))
                if colour_column is not None and c == colour_column:
                    on = str(v) in ("yes", "in use")
                    item.setForeground(QBrush(QColor("#5fd08f" if on else MUTED)))
                table.setItem(r, c, item)

    def load_vm_results(self, directory):
        """Read the vm_*.txt files the simulator writes in virtual memory mode"""
        stats_path = os.path.join(directory, "vm_stats.out")
        if not os.path.exists(stats_path):
            return
        self.vm_hint.setText("* = page table of a process that has exited, as it was at exit")
        self.vm_hint.show()
        stats = {}
        with open(stats_path) as f:
            for line in f:
                key, _, value = line.rstrip("\n").partition(": ")
                stats[key] = value
        for key, card in self.vm_cards.items():
            card.setValue(stats.get(key, "—"))
        timeline = vmview.Timeline.from_file(os.path.join(directory, "vm_timeline.txt"))
        self._fill(self.vm_stats_table, [(k, v) for k, v in stats.items() if not re.match(r"P\d+ ", k)])

        pids = sorted({int(m.group(1)) for k in stats for m in [re.match(r"P(\d+) Name", k)] if m})
        procs = []
        for pid in pids:
            g = lambda suffix: stats.get("P%d %s" % (pid, suffix), "")
            procs.append((pid, g("Name"), g("State"), g("Resident Pages"), g("Accesses"), g("Page Faults"), g("TLB Hit Rate"),
                          g("Pages Evicted"), g("Instructions")))
        self._fill(self.vm_proc_table, procs)
        self.vm_names = {p[0]: p[1] for p in procs} or self.vm_names

        def rows_of(name, columns):
            path = os.path.join(directory, name)
            out = []
            if os.path.exists(path):
                with open(path) as f:
                    for line in f:
                        if line.startswith("#") or not line.strip():
                            continue
                        parts = line.split()
                        if len(parts) >= columns:
                            out.append(parts)
            return out

        pt = []
        for p in rows_of("vm_pagetable.txt", 10):
            pid, vpn, vaddr, region, valid, present, frame, perm, dirty, ref = p[:10]
            pt.append((pid, vpn, vaddr, region, "yes" if valid == "1" else "no", "yes" if present == "1" else "no",
                       frame if frame != "-1" else "—", "".join(c if b == "1" else "-" for c, b in zip("rwx", perm)),
                       "yes" if dirty == "1" else "", "yes" if ref == "1" else ""))
        self._pt_rows = pt
        self.refresh_vm_page_table()
        fr = []
        for p in rows_of("vm_frames.txt", 6):
            fr.append((p[0], "in use" if p[1] == "1" else "free", p[2], p[3], p[4], p[5]))
        self._fill(self.vm_frame_table, fr, colour_column=1)
        tl = []
        for p in rows_of("vm_tlb.txt", 5):
            tl.append((p[0], "yes" if p[1] == "1" else "no", p[2], p[3], p[4]))
        self._fill(self.vm_tlb_table, tl, colour_column=1)
        for widget, name in ((self.vm_events, "vm_trace.log"), (self.vm_console, "vm_console.log")):
            path = os.path.join(directory, name)
            text = open(path).read() if os.path.exists(path) else ""
            widget.setPlainText("\n".join(text.splitlines()[-1500:]))
            widget.verticalScrollBar().setValue(widget.verticalScrollBar().maximum())

        if timeline is not None and len(timeline):
            regions = {}
            for pid_s, vpn_s, vaddr_s, region, *_ in pt:
                name = region.rstrip("*")
                pages = regions.setdefault(int(pid_s), [])
                if not pages or pages[-1][0] != name:
                    pages.append((name, []))
                pages[-1][1].append((int(vpn_s, 16), int(vaddr_s, 16)))
            self.vm_dash.load(timeline, regions, self.vm_names)       # also refreshes the cards to the end-of-run totals
        else:
            self.vm_dash.clear()
        self._vm_loading = True
        current = self.vm_proc_combo.currentData()
        self.vm_proc_combo.clear()
        for p in procs:
            self.vm_proc_combo.addItem("pid %s — %s  (%s)" % (p[0], p[1], p[2].split(" (")[0] or "?"), p[0])
        if current is not None:
            idx = self.vm_proc_combo.findData(current)
            if idx >= 0:
                self.vm_proc_combo.setCurrentIndex(idx)
        self._vm_loading = False
        if current not in (None, 1) and self.vm_proc_combo.currentData() == current:
            self.vm_process_selected()

    def refresh_vm_page_table(self, _checked=None):
        rows = getattr(self, "_pt_rows", [])
        if self.vm_resident_only.isChecked():
            rows = [r for r in rows if r[5] == "yes"]
        self._fill(self.vm_pt_table, rows, colour_column=5)

    def vm_process_selected(self, _index=None):
        """Show the registers and memory of the chosen process in the Registers / Memory tabs"""
        if self._vm_loading:
            return
        pid = self.vm_proc_combo.currentData()
        if pid is None:
            return
        for name, loader in (("register_p%s.mem", self.load_registers), ("D_Memory_p%s.mem", self.load_data_memory),
                             ("stack_mem_p%s.mem", self.load_stack_memory)):
            path = os.path.join(self.base_dir, name % pid)
            if os.path.exists(path):
                loader(path)
        self.tidy_tables()

    def selection_changed(self, _text=""):
        """A different program was selected: any step-by-step run in progress no longer applies."""
        self.current_step = 0
        self.load_program_listing()

    def read_listing(self, path):
        """pc -> assembly text for a .mc file (disassembled from the machine-code words)"""
        listing = {}
        try:
            with open(path) as f:
                for line in f:
                    m = re.match(r"\s*0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]{8})\s*,", line)
                    if m and m.group(2).lower() != "ffffffff":
                        pc = int(m.group(1), 16)
                        listing[pc] = disassemble(int(m.group(2), 16), pc)
        except OSError as e:
            self.output_log.append(f"Warning: could not read {path}: {e}")
        return listing

    def load_program_listing(self):
        """Read pc -> assembly text from the selected .mc file so the pipeline view can show instructions."""
        name = self.file_dropdown.currentText() if hasattr(self, "file_dropdown") else ""
        path = os.path.join(self.base_dir, name)
        self.program = self.read_listing(path) if name and os.path.isfile(path) else {}
        self.proc_programs = {1: self.program}

    def program_of(self, snapshot):
        return self.proc_programs.get(snapshot.get("pid", 1), self.program)

    def clear_results(self):
        """Clear all displayed results"""
        for table in (self.stats_table, self.register_table, self.data_memory_table,
                      self.stack_memory_table, self.bp_table, self.snapshot_table):
            table.setRowCount(0)
        for card in self.stat_cards.values():
            card.setValue("—")

        # Reset snapshot navigation
        self.snapshots = []
        self.current_snapshot_index = 0
        self.cycle_slider.blockSignals(True)
        self.cycle_slider.setRange(0, 0)
        self.cycle_slider.setValue(0)
        self.cycle_slider.blockSignals(False)
        self.cycle_slider.setEnabled(False)
        for btn in (self.first_button, self.prev_button, self.next_button, self.last_button):
            btn.setEnabled(False)
        self.cycle_label.setText("No snapshots")

        # Clear pipeline visualization
        self.pipeline_visualizer.setSnapshot(None)
        self.clear_vm_results()

    def make_table(self, headers, widths=None, mono=True):
        """A read-only, alternating-row table whose columns the user can drag to resize."""
        table = QTableWidget(0, len(headers))
        table.setHorizontalHeaderLabels(headers)
        table.setAlternatingRowColors(True)
        table.setShowGrid(False)
        table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        table.setSelectionBehavior(QAbstractItemView.SelectRows)
        table.setWordWrap(False)
        table.setTextElideMode(Qt.ElideRight)
        table.setHorizontalScrollMode(QAbstractItemView.ScrollPerPixel)
        table.setVerticalScrollMode(QAbstractItemView.ScrollPerPixel)
        table.verticalHeader().hide()
        table.verticalHeader().setDefaultSectionSize(28)
        header = table.horizontalHeader()
        header.setSectionResizeMode(QHeaderView.Interactive)
        header.setStretchLastSection(True)
        header.setMinimumSectionSize(70)
        header.setHighlightSections(False)
        header.setDefaultAlignment(Qt.AlignLeft | Qt.AlignVCenter)
        for col, width in enumerate(widths or []):
            table.setColumnWidth(col, width)
        if mono:
            f = QFont(MONO_FONT)
            f.setPointSizeF(10)
            table.setFont(f)
        return table

    def _wrap(self, widget, margins=(10, 10, 10, 10)):
        page = QWidget()
        lay = QVBoxLayout(page)
        lay.setContentsMargins(*margins)
        lay.setSpacing(10)
        lay.addWidget(widget)
        return page, lay

    def create_stats_tab(self):
        """Create the statistics tab: headline cards above the full table"""
        self.stats_table = self.make_table(["Statistic", "Value"], widths=[260], mono=False)
        page, lay = self._wrap(self.stats_table)

        self.stat_cards = {
            "Total Cycles": StatCard("Cycles"),
            "Instructions Executed": StatCard("Instructions"),
            "CPI": StatCard("CPI"),
            "Total Stalls": StatCard("Stalls"),
        }
        cards = QHBoxLayout()
        cards.setSpacing(10)
        for card in self.stat_cards.values():
            cards.addWidget(card, 1)
        lay.insertLayout(0, cards)
        self.tabs.addTab(page, "Statistics")

    def create_registers_tab(self):
        """Create the registers tab"""
        self.register_table = self.make_table(["Register", "Decimal", "Hex"], widths=[140, 200])
        page, _ = self._wrap(self.register_table)
        self.tabs.addTab(page, "Registers")

    def create_memory_tab(self):
        """Create the memory tab (data and stack memory)"""
        memory_tabs = QTabWidget()
        self.data_memory_table = self.make_table(["Address", "Decimal", "Hex"], widths=[180, 200])
        self.stack_memory_table = self.make_table(["Address", "Decimal", "Hex"], widths=[180, 200])
        memory_tabs.addTab(self._wrap(self.data_memory_table, (6, 6, 6, 6))[0], "Data Memory")
        memory_tabs.addTab(self._wrap(self.stack_memory_table, (6, 6, 6, 6))[0], "Stack Memory")
        page, _ = self._wrap(memory_tabs, (6, 6, 6, 6))
        self.tabs.addTab(page, "Memory")

    def create_bp_tab(self):
        """Create the branch predictor tab"""
        self.bp_table = self.make_table(["PC", "Prediction", "Actual", "Outcome"], widths=[150, 160, 160])
        page, _ = self._wrap(self.bp_table)
        self.tabs.addTab(page, "Branch Predictor")

    def create_snapshots_tab(self):
        """Create the tab with the details of the cycle selected in the pipeline view"""
        self.snapshot_table = self.make_table(["Stage", "Property", "Value"], widths=[90, 170], mono=True)
        page, lay = self._wrap(self.snapshot_table)

        self.view_log_button = QPushButton("View raw snapshot log")
        self.view_log_button.clicked.connect(self.view_raw_log_file)
        row = QHBoxLayout()
        row.addStretch(1)
        row.addWidget(self.view_log_button)
        lay.addLayout(row)
        self.tabs.addTab(page, "Cycle Details")

    def tidy_tables(self):
        """Left-align the last column so hex values sit next to their decimal neighbour"""
        for table in (self.register_table, self.data_memory_table, self.stack_memory_table):
            last = table.columnCount() - 1
            for row in range(table.rowCount()):
                item = table.item(row, last)
                if item:
                    item.setTextAlignment(Qt.AlignLeft | Qt.AlignVCenter)

    def load_results(self, directory):
        """Load simulation results from directory"""
        if not directory:
            return
        
        self.output_log.append(f"Loading results from: {directory}")
        
        # Load stats
        stats_path = os.path.join(directory, "stats.out")
        if os.path.exists(stats_path):
            self.load_stats(stats_path)
            self.output_log.append("Loaded statistics.")
        else:
            self.output_log.append("Warning: stats.out file not found.")
        
        # Load registers
        registers_path = os.path.join(directory, "register.mem")
        if os.path.exists(registers_path):
            self.load_registers(registers_path)
            self.output_log.append("Loaded register values.")
        else:
            self.output_log.append("Warning: register.mem file not found.")
        
        # Load memory
        data_memory_path = os.path.join(directory, "D_Memory.mem")
        if os.path.exists(data_memory_path):
            self.load_data_memory(data_memory_path)
            self.output_log.append("Loaded data memory contents.")
        else:
            self.output_log.append("Warning: D_Memory.mem file not found.")
            
        stack_memory_path = os.path.join(directory, "stack_mem.mem")
        if os.path.exists(stack_memory_path):
            self.load_stack_memory(stack_memory_path)
            self.output_log.append("Loaded stack memory contents.")
        else:
            self.output_log.append("Warning: stack_mem.mem file not found.")
        
        # Load branch predictor
        bp_path = os.path.join(directory, "BP_info.txt")
        if os.path.exists(bp_path):
            self.load_bp(bp_path)
            self.output_log.append("Loaded branch predictor information.")
        else:
            self.output_log.append("Warning: BP_info.txt file not found.")
        self.tidy_tables()
        self.load_vm_results(directory)
    
    def load_stats(self, file_path):
        """Load simulation statistics from file"""
        try:
            with open(file_path, 'r') as f:
                lines = f.readlines()

            self.stats_data = {}
            for line in lines:
                parts = line.strip().split(':')
                if len(parts) >= 2:
                    key = parts[0].strip()
                    value = ':'.join(parts[1:]).strip()
                    self.stats_data[key] = value

            self.stats_table.setRowCount(0)
            headline = ("Total Cycles", "Instructions Executed", "CPI")
            for key, value in self.stats_data.items():
                row = self.stats_table.rowCount()
                self.stats_table.insertRow(row)
                key_item, value_item = QTableWidgetItem(key), QTableWidgetItem(value)
                if key in headline:
                    for item in (key_item, value_item):
                        font = item.font()
                        font.setBold(True)
                        item.setFont(font)
                self.stats_table.setItem(row, 0, key_item)
                self.stats_table.setItem(row, 1, value_item)

            for key, card in self.stat_cards.items():
                card.setValue(self.stats_data.get(key, "—"))
            return True
        except Exception as e:
            self.output_log.append(f"Error loading statistics: {str(e)}")
            return False

    def load_registers(self, file_path):
        """Load register values from register.mem file"""
        self.register_data = {}
        
        register_descriptions = {
            "x0": "zero",
            "x1": "ra (Return Address)",
            "x2": "sp (Stack Pointer)",
            "x3": "gp (Global Pointer)",
            "x4": "tp (Thread Pointer)",
            "x5": "t0 (Temporary)",
            "x6": "t1 (Temporary)",
            "x7": "t2 (Temporary)",
            "x8": "s0/fp (Saved/Frame Pointer)",
            "x9": "s1 (Saved Register)",
            "x10": "a0 (Argument/Return Value)",
            "x11": "a1 (Argument/Return Value)",
            "x12": "a2 (Argument)",
            "x13": "a3 (Argument)",
            "x14": "a4 (Argument)",
            "x15": "a5 (Argument)",
            "x16": "a6 (Argument)",
            "x17": "a7 (Argument)",
            "x18": "s2 (Saved Register)",
            "x19": "s3 (Saved Register)",
            "x20": "s4 (Saved Register)",
            "x21": "s5 (Saved Register)",
            "x22": "s6 (Saved Register)",
            "x23": "s7 (Saved Register)",
            "x24": "s8 (Saved Register)",
            "x25": "s9 (Saved Register)",
            "x26": "s10 (Saved Register)",
            "x27": "s11 (Saved Register)",
            "x28": "t3 (Temporary)",
            "x29": "t4 (Temporary)",
            "x30": "t5 (Temporary)",
            "x31": "t6 (Temporary)"
        }
        
        with open(file_path, 'r') as f:
            lines = f.readlines()
            for line in lines:
                parts = line.strip().split(" - ")
                if len(parts) == 2:
                    reg, value_str = parts
                    # Handle hex format if present
                    try:
                        if "0x" in value_str and "(" in value_str:
                            # Format like "0x0 (0)"
                            hex_part = value_str.split("(")[0].strip()
                            value = int(hex_part, 16)
                        else:
                            value = int(value_str, 0)  # Auto-detect base (0x for hex)
                        self.register_data[reg] = value
                    except ValueError:
                        self.output_log.append(f"Warning: Could not parse register value: {value_str}")
                        self.register_data[reg] = 0
        
        # Update table
        self.register_table.setRowCount(len(self.register_data))
        for row, (reg, value) in enumerate(self.register_data.items()):
            # Create a bold font for selected registers
            bold_font = QFont()
            bold_font.setBold(True)
            
            # Register name
            reg_item = QTableWidgetItem(reg)
            self.register_table.setItem(row, 0, reg_item)
            
            # Decimal value
            dec_item = QTableWidgetItem(f"{value}")
            dec_item.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
            self.register_table.setItem(row, 1, dec_item)
            
            # Hex value
            hex_item = QTableWidgetItem(f"0x{value:08x}")
            hex_item.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
            self.register_table.setItem(row, 2, hex_item)
            
            # Highlight result register (a0/x10) and make it bold
            if reg == "x10":
                for col in range(3):
                    item = self.register_table.item(row, col)
                    item.setBackground(QBrush(QColor(HIGHLIGHT_COLOR)))
                    item.setForeground(QBrush(QColor("white")))
                    item.setFont(bold_font)
            
            # Make other important registers bold (like sp, ra, etc.)
            if reg in ["x1", "x2", "x3", "x10", "x11"]:
                for col in range(3):
                    item = self.register_table.item(row, col)
                    item.setFont(bold_font)
    
    def load_data_memory(self, file_path):
        """Load data memory from D_Memory.mem file"""
        self.data_memory = {}
        with open(file_path, 'r') as f:
            lines = f.readlines()
            for line in lines:
                if line.startswith("Addr "):
                    parts = line.split(":")
                    if len(parts) >= 2:
                        addr = parts[0].replace("Addr ", "").strip()
                        value_str = parts[1].strip()
                        
                        # Handle different formats
                        try:
                            if "(" in value_str:
                                # Format: "0x00000000 (0)"
                                hex_part = value_str.split("(")[0].strip()
                                value = int(hex_part, 16)
                            else:
                                value = int(value_str, 16)
                            self.data_memory[addr] = value
                        except ValueError:
                            self.output_log.append(f"Warning: Could not parse memory value: {value_str}")
                            self.data_memory[addr] = 0
        
        # Bold font for highlighting
        bold_font = QFont()
        bold_font.setBold(True)
        
        # Update table
        self.data_memory_table.setRowCount(len(self.data_memory))
        for row, (addr, value) in enumerate(self.data_memory.items()):
            addr_item = QTableWidgetItem(addr)
            self.data_memory_table.setItem(row, 0, addr_item)
            
            # Decimal value
            dec_item = QTableWidgetItem(f"{value}")
            dec_item.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
            self.data_memory_table.setItem(row, 1, dec_item)
            
            # Hex value
            hex_item = QTableWidgetItem(f"0x{value:08x}")
            hex_item.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
            self.data_memory_table.setItem(row, 2, hex_item)
            
            # Highlight first memory location (input value) with purple
            if row == 0:
                for col in range(3):
                    item = self.data_memory_table.item(row, col)
                    item.setBackground(QBrush(QColor(HIGHLIGHT_COLOR)))
                    item.setForeground(QBrush(QColor("white")))
                    item.setFont(bold_font)
    
    def load_stack_memory(self, file_path):
        """Load stack memory from stack_mem.mem file"""
        self.stack_memory = {}
        with open(file_path, 'r') as f:
            lines = f.readlines()
            for line in lines:
                if line.startswith("Addr "):
                    parts = line.split(":")
                    if len(parts) >= 2:
                        addr = parts[0].replace("Addr ", "").strip()
                        value_str = parts[1].strip()
                        
                        # Handle different formats
                        try:
                            if "(" in value_str:
                                # Format: "0x00000000 (0)"
                                hex_part = value_str.split("(")[0].strip()
                                value = int(hex_part, 16)
                            else:
                                value = int(value_str, 16)
                            self.stack_memory[addr] = value
                        except ValueError:
                            self.output_log.append(f"Warning: Could not parse stack value: {value_str}")
                            self.stack_memory[addr] = 0
        
        # Bold font for highlighting
        bold_font = QFont()
        bold_font.setBold(True)
        
        # Update table
        self.stack_memory_table.setRowCount(len(self.stack_memory))
        for row, (addr, value) in enumerate(self.stack_memory.items()):
            addr_item = QTableWidgetItem(addr)
            self.stack_memory_table.setItem(row, 0, addr_item)
            
            # Decimal value
            dec_item = QTableWidgetItem(f"{value}")
            dec_item.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
            self.stack_memory_table.setItem(row, 1, dec_item)
            
            # Hex value
            hex_item = QTableWidgetItem(f"0x{value:08x}")
            hex_item.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
            self.stack_memory_table.setItem(row, 2, hex_item)
            
            # Highlight non-zero entries with purple
            if value != 0:
                for col in range(3):
                    item = self.stack_memory_table.item(row, col)
                    item.setBackground(QBrush(QColor(HIGHLIGHT_COLOR)))
                    item.setForeground(QBrush(QColor("white")))
                    item.setFont(bold_font)
                    
    def load_bp(self, file_path):
        """Load branch predictor info from BP_info.txt file"""
        self.bp_data = []
        with open(file_path, 'r') as f:
            lines = f.readlines()
            # Skip header lines
            for line in lines[2:]:
                parts = line.strip().split("\t")
                if len(parts) >= 4:  # Ensure we have at least 4 parts
                    # Take only the first 4 columns that match our table
                    self.bp_data.append(parts[:4])
        
        # Bold font for highlighting
        bold_font = QFont()
        bold_font.setBold(True)
        
        # Update table
        self.bp_table.setRowCount(len(self.bp_data))
        for row, data in enumerate(self.bp_data):
            for col, value in enumerate(data):
                item = QTableWidgetItem(value)
                self.bp_table.setItem(row, col, item)
                
                # Highlight active entries
                if col == 1 and value == "Yes":
                    # Make sure all cells are created before setting background
                    for c in range(4):  # Changed from 5 to 4 to match actual column count
                        # Create items if they don't exist
                        if self.bp_table.item(row, c) is None:
                            self.bp_table.setItem(row, c, QTableWidgetItem(""))
                        # Now set the background
                        cell_item = self.bp_table.item(row, c)
                        cell_item.setBackground(QBrush(QColor(HIGHLIGHT_COLOR)))
                        cell_item.setForeground(QBrush(QColor("white")))
                        cell_item.setFont(bold_font)
    
    def step_simulation(self):
        """Run a single step of the simulation"""
        # Check if executable exists
        if not os.path.exists(self.executable_path):
            reply = QMessageBox.question(self, "Compile First",
                                      "The simulator hasn't been compiled yet. Compile now?",
                                      QMessageBox.Yes | QMessageBox.No,
                                      QMessageBox.Yes)
            if reply == QMessageBox.Yes:
                self.compile_simulator()
            else:
                return

        if not os.path.exists(self.executable_path):
            QMessageBox.critical(self, "Error", "Could not find simulator executable.")
            return

        # Get selected test file
        if self.file_dropdown.count() == 0:
            QMessageBox.critical(self, "Error", "No test files available.")
            return

        selected_file = self.file_dropdown.currentText()
        input_path = os.path.join(self.base_dir, selected_file)

        if not os.path.exists(input_path):
            QMessageBox.critical(self, "Error", f"Test file not found: {input_path}")
            return
            
        # If this is our first step, clear previous results
        if not hasattr(self, 'current_step') or self.current_step == 0:
            self.clear_results()
            self.reset_simulation_files()
            self.output_log.append(f"Starting step-by-step simulation with input file: {selected_file}")
            
            # Clear any existing cycle_snapshots.log file to avoid confusion with old data
            snapshots_path = os.path.join(self.base_dir, "cycle_snapshots.log")
            try:
                if os.path.exists(snapshots_path):
                    os.remove(snapshots_path)
                    self.output_log.append("Removed old cycle_snapshots.log file")
            except Exception as e:
                self.output_log.append(f"Warning: Could not remove old log file: {str(e)}")
        
        # Update step counter and status
        self.current_step += 1
        self.output_log.append(f"Executing step {self.current_step}...")
        self.set_status(f"Executing step {self.current_step}...")
        self.step_program_finished = False
        self.progress_bar.show()
        
        # Get trace instruction parameters
        trace_inst_num = None
        trace_inst_pc = None
        
        if self.trace_inst_checkbox.isChecked():
            if self.trace_by_num_radio.isChecked() and self.trace_inst_num_input.text():
                try:
                    trace_inst_num = int(self.trace_inst_num_input.text())
                except ValueError:
                    self.output_log.append(f"Warning: Invalid instruction number: {self.trace_inst_num_input.text()}")
            elif self.trace_by_pc_radio.isChecked() and self.trace_pc_input.text():
                try:
                    # Try to parse as hex or decimal
                    if self.trace_pc_input.text().startswith("0x"):
                        trace_inst_pc = int(self.trace_pc_input.text(), 16)
                    else:
                        trace_inst_pc = int(self.trace_pc_input.text())
                except ValueError:
                    self.output_log.append(f"Warning: Invalid PC value: {self.trace_pc_input.text()}")
        
        # Log the state of the pipeline print checkbox
        pipeline_print = self.print_pipeline_checkbox.isChecked()
        self.output_log.append(f"Print Pipeline Registers: {'Enabled' if pipeline_print else 'Disabled'}")
        
        # Run simulation in a separate thread - with single_step flag
        self.sim_thread = SimulatorThread(
            self.executable_path, 
            input_path, 
            pipelining=self.pipelining_checkbox.isChecked(),
            forwarding=self.forwarding_checkbox.isChecked(),
            print_reg_each_cycle=self.print_reg_checkbox.isChecked(),
            print_pipeline_reg=pipeline_print,  # Explicitly capture this value
            print_bp_info=self.print_bp_checkbox.isChecked(),
            save_snapshots=True,  # Always save snapshots in step mode
            trace_inst=self.trace_inst_checkbox.isChecked(),
            trace_inst_num=trace_inst_num,
            trace_inst_pc=trace_inst_pc,
            step_mode=True,  # Always true for step simulation
            single_step=True
        )
        self.sim_thread.extra_args = self.vm_launch_args()
        self.sim_thread.progress.connect(self.update_simulation_progress)
        self.sim_thread.finished.connect(self.step_finished)
        self.sim_thread.start()
    
    def step_finished(self, success, message):
        """Handle completion of a single step"""
        self.progress_bar.hide()
        
        if success:
            self.output_log.append(f"Step {self.current_step} completed")
            
            # Load the results
            self.load_results(self.base_dir)
            
            # Always try to load snapshots in step mode, showing the newest cycle
            self.load_snapshots(select_last=True)
            self.set_status(f"Step {self.current_step} done")
            
            # The program ran to completion: the next Step starts a fresh run.
            if self.step_program_finished:
                self.output_log.append("Program finished. The next Step starts a new run.")
                self.current_step = 0
        else:
            self.output_log.append(f"Step failed: {message}")
            # Reset step counter on failure
            self.current_step = 0

if __name__ == "__main__":
    app = QApplication(sys.argv)
    app.setStyle("Fusion")
    window = SimulatorGUI()
    window.show()
    sys.exit(app.exec_()) 