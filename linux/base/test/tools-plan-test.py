"""Exercise the actual offline-plan parser without loading any installer or starting apt."""
import ast
from pathlib import Path
import unittest
from types import SimpleNamespace


class Plans(unittest.TestCase):
    def setUp(self):
        tree=ast.parse((Path(__file__).resolve().parent/'tools-plan-reference.py').read_text('utf-8'))
        names={'need','verify_plan','simulate'}
        tree.body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in names]
        self.impl={}
        exec(compile(tree,'tools_update.py','exec'), self.impl)
        self.plan=[dict(Package='gcc',Version='4:13.2.0-7ubuntu1'),dict(Package='make',Version='4.3-4.1build2')]
        self.lines=['Inst gcc (4:13.2.0-7ubuntu1 local-deb [amd64])','Inst make:amd64 (4.3-4.1build2 local-deb [amd64])']

    def test_order_epoch_arch(self):
        self.impl['verify_plan'](self.plan,'\n'.join(self.lines[::-1]+['Conf gcc (4:13.2.0-7ubuntu1 local-deb [amd64])']))

    def test_strict_set(self):
        a,b=self.lines
        for lines in ([a],[a,b,b],[a,b,'Remv cpp'],[a,b,'Purg cpp'],[a,b,'Inst extra (1)'],
                      [a,b.replace('amd64','arm64')],[a.replace('4:',''),b],[a,'Inst make [4.0] (4.3-4.1build2)']):
            with self.subTest(lines=lines),self.assertRaises(SystemExit):
                self.impl['verify_plan'](self.plan,'\n'.join(lines))

    def test_apt_invocation(self):
        files=['/mnt/debs/00.deb','/mnt/debs/01.deb']
        def run(argv,**kw):
            self.assertEqual(argv[0],'/usr/bin/apt-get')
            self.assertIn('--simulate',argv)
            self.assertIn('--no-remove',argv)
            self.assertNotIn('--no-download',argv)
            self.assertIn('Dir::Etc::sourcelist=/dev/null',argv)
            self.assertIn('Dir::Etc::sourceparts=-',argv)
            self.assertEqual(argv[-3:],['install',*files])
            self.assertEqual(kw['env']['LC_ALL'],'C')
            return SimpleNamespace(returncode=0,stdout='\n'.join(self.lines))
        self.impl['subprocess']=SimpleNamespace(run=run,DEVNULL=-3)
        self.impl['simulate'](self.plan, files)
        self.impl['subprocess'].run=lambda *a,**kw:SimpleNamespace(returncode=100,stdout='',stderr='')
        with self.assertRaisesRegex(SystemExit,'APT_SIMULATION 100'):
            self.impl['simulate'](self.plan,files)


if __name__=='__main__':
    unittest.main()
