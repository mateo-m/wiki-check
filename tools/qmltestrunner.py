"""qmltestrunner for a computer that has the PyQt5 wheel but no Qt 5.15 tools."""

import ctypes
import os
import sys

import PyQt5

qt = os.path.join(os.path.dirname(PyQt5.__file__), "Qt5")
os.environ["QT_PLUGIN_PATH"] = os.path.join(qt, "plugins")
os.environ["QML2_IMPORT_PATH"] = os.path.join(qt, "qml")
if os.name == "nt":
    # Without these, Qt has no letters to draw and sends the results to the debugger.
    os.environ.setdefault("QT_QPA_FONTDIR", os.path.join(os.environ["WINDIR"], "Fonts"))
    os.environ["QT_ASSUME_STDERR_HAS_CONSOLE"] = "1"
    folder = os.path.join(qt, "bin")
    os.add_dll_directory(folder)
    os.environ["PATH"] = folder + os.pathsep + os.environ["PATH"]
    library = ctypes.CDLL(os.path.join(folder, "Qt5QuickTest.dll"))
    run = getattr(library, "?quick_test_main@@YAHHPEAPEADPEBD1@Z")
else:
    library = ctypes.CDLL(os.path.join(qt, "lib", "libQt5QuickTest.so.5"))
    run = library._Z15quick_test_mainiPPcPKcS2_
arguments = [argument.encode() for argument in sys.argv]
sys.exit(run(len(arguments), (ctypes.c_char_p * (len(arguments) + 1))(*arguments, None), b"qml", b""))
