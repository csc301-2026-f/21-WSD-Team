# SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
# SPDX-License-Identifier: GPL-3.0-only
from time import sleep
from . import create_backend

if __name__ =="__main__":
    backend = create_backend("debug session")
    backend.start()
    print(backend.get_devices())
    try:
        r"""while True:
            print(backend.get_device_metrics(1))
            print(backend.get_process_metrics(1))
            print(backend.get_file_activity(1))
            print(f"\n\n\n")
            sleep(1)"""
        handle, err = backend.file_mover.start_move(
                "C:\\Users\\eatehbaby\\ETWTest\\fedora.iso"
                ,"C:"
                ,"Users\\eatehbaby\\Desktop\\fedora.iso")
        print(handle,"\n\n\n")
        print(err,"\n\n\n")
        while True:
            print(handle.is_running(), "   ", handle.bytes_moved, "   ", handle.error, "   ", handle.status)
            sleep(0.05)
    finally:
        backend.close()