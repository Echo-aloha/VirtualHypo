from pathlib import Path
import sys

print(sum(Path(sys.argv[1]).read_bytes()))
