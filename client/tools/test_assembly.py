"""Supplementary fixture tests. Do not use credentials or a deployment tree."""
import sys
from pathlib import Path
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import assemble

class Assembly(unittest.TestCase):
    def test_contract(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d).resolve()
            template = b"sample=@@VH_EXAMPLE_1@@"
            (root/"x.in").write_bytes(template)
            field = "@@VH_EXAMPLE_1@@"
            item = dict(stored="x.in",path="x",digest=assemble.sha(template),tokens=[field])
            registry = dict(role="example",source="demo",files=[item])
            values = {field:"fictional"}
            row = dict(values=values,sha256=assemble.sha(b"sample=fictional"))
            plan = dict(role="example",source="demo",outputs={"x":row})
            self.assertEqual(assemble.check(root,registry,plan)["x"],b"sample=fictional")
            for value in ("",field,"unapproved","line\nfeed"):
                values[field] = value
                with self.assertRaises(ValueError):
                    assemble.check(root,registry,plan)
            values.clear()
            with self.assertRaises(ValueError):
                assemble.check(root,registry,plan)
            (root/"x.in").write_bytes(b"other")
            with self.assertRaises(ValueError):
                assemble.check(root,registry)
    def test_names(self):
        for name in ("../x","COM1.log","a//b","a:b","x/..","a.","/foo"):
            with self.assertRaises(ValueError):
                assemble.relative(name)

if __name__ == "__main__":
    unittest.main()
