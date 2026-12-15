internal static class Review
{
    public static async Task<int> Main()
    {
        var results = new List<string>();
        async Task Check(string name, Func<Task> action)
        {
            try { await action(); results.Add(name + " PASS"); }
            catch (Exception error) { results.Add(name + " FAIL " + error); }
        }
        var lab = Directory.CreateTempSubdirectory("v303-");
        try
        {
            await Check("cleanup", () => { CleanupCases.Run(lab.FullName); return Task.CompletedTask; });
            await Check("compiler", () => { CompilerCases.Run(lab.FullName); return Task.CompletedTask; });
            await Check("installed", () =>
            {
                var bin = Environment.GetEnvironmentVariable("PATH")!.Split(';').First(p => File.Exists(Path.Combine(p, "cl.exe")));
                var root = Directory.GetParent(bin)!.Parent!.Parent!.Parent!;
                var selected = VirtualHypo.Windows.WindowsTaskRunner.SelectCompiler(root.FullName);
                File.WriteAllText(Path.Combine(lab.FullName, "msvc.version"), Path.GetFileName(selected));
                if (VirtualHypo.Windows.WindowsTaskRunner.SelectCompiler(root.FullName, lab.FullName) != selected)
                    throw new Exception("pin mismatch");
                var cl = Path.Combine(selected, @"bin\Hostx64\x64\cl.exe");
                Console.WriteLine("MSVC " + Path.GetFileName(selected) + " " +
                    System.Diagnostics.FileVersionInfo.GetVersionInfo(cl).FileVersion);
                return Task.CompletedTask;
            });
            await Check("transport", WindowsPackageTests.RunTransport);
        }
        finally { lab.Delete(true); }
        foreach (var assembly in new[] { typeof(VirtualHypo.Windows.WindowsTaskRunner).Assembly, typeof(Review).Assembly })
        {
            using var input = File.OpenRead(assembly.Location);
            results.Add(assembly.GetName().Name + " " + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(input)));
        }
        File.WriteAllLines("checks.txt", results);
        Console.WriteLine(string.Join("\n",results));
        return results.Any(x => x.Contains(" FAIL ")) ? 1 : 0;
    }
}
