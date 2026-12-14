"""Historical, pure tools-01-r1 dependency-plan test fixture. No installer."""
def need(ok, why):
    if not ok:
        raise SystemExit('STOP ' + why)


def verify_plan(plan, text):
    # LC_ALL=C. Permit exactly the pinned, new amd64 packages, including epochs.
    expected={p['Package']:p['Version'] for p in plan}
    found={}
    for line in text.splitlines():
        need(not line.startswith(('Remv ', 'Purg ', 'Broken ')), 'DEPENDENCY_CHANGE')
        if line.startswith('Inst '):
            tokens=line.split()
            need(len(tokens)>=3 and tokens[2].startswith('('), 'DEPENDENCY_FORMAT')
            name=tokens[1].removesuffix(':amd64')
            need(name not in found and name in expected, 'DEPENDENCY_EXTRA')
            found[name]=tokens[2][1:].rstrip(')')
    need(len(found)==len(plan) and found==expected, 'DEPENDENCY_PLAN')


def simulate(plan, files):
    # APT -s only. Disable repositories and binary cache so only dpkg status
    # and the explicit verified ISO packages participate. No fetch/install.
    cmd=['/usr/bin/apt-get','--simulate','--no-install-recommends','--no-remove',
         '-o','Dir::Etc::sourcelist=/dev/null','-o','Dir::Etc::sourceparts=-',
         '-o','Dir::Cache::pkgcache=','-o','Dir::Cache::srcpkgcache=','install',*files]
    r=subprocess.run(cmd, capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL,
                     env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LC_ALL':'C'})
    if r.returncode:
        for line in (r.stdout+'\n'+r.stderr).splitlines()[-10:]:
            if line and '://' not in line:
                print('APT',ascii(line[:180]),flush=True)
        raise SystemExit('STOP APT_SIMULATION '+str(r.returncode))
    verify_plan(plan, r.stdout)
