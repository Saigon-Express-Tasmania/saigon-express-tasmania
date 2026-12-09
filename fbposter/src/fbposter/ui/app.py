"""Entry point for `fbposter-ui`."""

from __future__ import annotations

import sys

from PySide6.QtWidgets import QApplication, QMessageBox

from fbposter.core.config import project_paths
from fbposter.core.errors import FbPosterError
from fbposter.ui.main_window import MainWindow


def main() -> None:
    app = QApplication(sys.argv)
    app.setApplicationName("fbposter")
    try:
        paths = project_paths()
    except FbPosterError as error:
        QMessageBox.critical(None, "fbposter", error.message)
        sys.exit(error.exit_code)
    window = MainWindow(paths)
    window.show()
    window.start()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
