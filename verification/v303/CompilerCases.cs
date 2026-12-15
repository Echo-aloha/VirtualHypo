using VirtualHypo.Windows;

internal static class CompilerCases
{
    internal static void Run(string lab)
    {
        var root = Directory.CreateDirectory(Path.Combine(lab,"tools")).FullName;
        var pin = Path.Combine(lab, "msvc.version");
        void Add(string version, string arch = "x64")
        {
            foreach (var file in new[] { $@"bin\Hostx64\{arch}\cl.exe", $@"bin\Hostx64\{arch}\link.exe",
                @"include\vcruntime.h", $@"lib\{arch}\libcmt.lib" })
            {
                var path = Path.Combine(root, version, file);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, "");
            }
        }
        void Expect(string result)
        {
            try
            {
                var actual = WindowsTaskRunner.SelectCompiler(root, lab);
                if (actual != Path.Combine(root,result)) throw new Exception("wrong selection " + actual);
            }
            catch (InvalidDataException error) when (error.Message == result) { }
        }
        Add("preview");
        Add("14.010.1");
        Expect("MSVC_NO_VALID_TOOLSET");
        Add("14.9.9");
        Expect("14.9.9");
        Add("14.10.1");
        Add("14.11.1", "arm64");
        Add("14.12.1");
        File.Delete(Path.Combine(root, @"14.12.1\lib\x64\libcmt.lib"));
        Expect("14.10.1");
        File.WriteAllText(pin, "14.9.9\r\n");
        Expect("14.9.9");
        File.WriteAllText(pin, "14.11.1");
        Expect("MSVC_X64_INCOMPLETE");
        File.WriteAllText(pin, "14.99.1");
        Expect("MSVC_VERSION_NOT_FOUND");
        foreach (var invalid in new[] { "", "../14.9.9", "14.010.1", "14.9", new string('1',65) })
        {
            File.WriteAllText(pin, invalid);
            Expect("MSVC_VERSION_INVALID");
        }
        Console.WriteLine("MSVC single numeric pinned missing architecture incomplete malformed PASS");
    }
}
