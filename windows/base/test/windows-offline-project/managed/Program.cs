if (args.Length != 1) return 2;
Console.WriteLine(File.ReadAllBytes(args[0]).Sum(value => (int)value));
return 0;
