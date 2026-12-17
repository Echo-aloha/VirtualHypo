// On-demand, unelevated. One exclusive handle, two fixed records. No credentials,
// client paths, network, broker, worker or VM control. Build without LAB for release.
using System;
using System.IO;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

static class Gate {
    const long GiB=1073741824L;
    static readonly string Root=Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
    static readonly string[] Roles={"linux","windows"};
    static readonly string[] Files={"gate","linux","windows"};
    static readonly string[] Sid={Service("Linux"),Service("Windows")};
    static readonly string User=WindowsIdentity.GetCurrent().User.Value;
    const string Sys="S-1-5-18", Admin="S-1-5-32-544";
    static string Service(string name) {
        using(var h=SHA1.Create()){
            byte[] a=h.ComputeHash(Encoding.Unicode.GetBytes(("VirtualHypoV3-A2-"+name).ToUpperInvariant()));
            string s="S-1-5-80";
            for(int i=0;i<20;i+=4)s+="-"+BitConverter.ToUInt32(a,i);
            return s;
        }
    }
    static void Need(bool ok){if(!ok)throw new InvalidDataException();}
    static string Hash(string v){
        using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(Encoding.ASCII.GetBytes(v))).Replace("-","");
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Info { public uint flags; public uint c1,c2,a1,a2,w1,w2,volume,high,low,links,id1,id2; }
    [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(SafeFileHandle f,out Info data);
    [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int kind,IntPtr data,int size,out int used);
    static string Boot(){
#if LAB
        return Environment.GetEnvironmentVariable("LAB_BOOT")??"testboot";
#else
        var b=Marshal.AllocHGlobal(64);
        try{
            int n;Need(NtQuerySystemInformation(90,b,64,out n)==0 && n>=16);
            var id=(Guid)Marshal.PtrToStructure(b,typeof(Guid));Need(id!=Guid.Empty);
            return id.ToString("N");
        }finally{Marshal.FreeHGlobal(b);}
#endif
    }
    static bool IsSystem(){
#if LAB
        return Environment.GetEnvironmentVariable("LAB_ACTOR")=="system";
#else
        return User==Sys;
#endif
    }
    static bool Controller(int r){
#if LAB
        return Environment.GetEnvironmentVariable("LAB_ACTOR")==Roles[r];
#else
        return User==Sid[r];
#endif
    }
    static void ValidateAcl(FileSystemSecurity a,int index){
        Need(a.AreAccessRulesProtected);
        string owner=a.GetOwner(typeof(SecurityIdentifier)).Value;
        Need(owner==Sys||owner==Admin);
        foreach(FileSystemAccessRule rule in a.GetAccessRules(true,true,typeof(SecurityIdentifier))){
            string id=rule.IdentityReference.Value;
            if(id==Sys||id==Admin)continue;
            int mask=(int)rule.FileSystemRights;
            // Controllers may write data in the guard and their own record only.
            int rights=0x1200a9;
            if(index>=0 && ((id==Sid[0]&&index!=2)||(id==Sid[1]&&index!=1)))rights|=0x116;
            Need(rule.AccessControlType==AccessControlType.Allow && (mask & ~rights)==0);
        }
    }
    static string Plain(FileStream f,int index){
        Info s;
        Need(GetFileInformationByHandle(f.SafeFileHandle,out s)&&s.links==1&&(s.flags&0x410)==0);
#if !LAB
        ValidateAcl(f.GetAccessControl(),index);
#endif
        return s.volume+"-"+s.id1+"-"+s.id2;
    }
    static string Load(FileStream f){
        Need(f.Length>0 && f.Length<=2048);
        f.Position=0;
        byte[] b=new byte[(int)f.Length];
        Need(f.Read(b,0,b.Length)==b.Length);
        string raw=Encoding.ASCII.GetString(b);
        int pos=raw.LastIndexOf('#');
        Need(pos>0 && Hash(raw.Substring(0,pos))==raw.Substring(pos+1));
        return raw.Substring(0,pos);
    }
    static void Store(FileStream f,string value){
        byte[] b=Encoding.ASCII.GetBytes(value+"#"+Hash(value));
        f.Position=0;f.Write(b,0,b.Length);f.SetLength(b.Length);f.Flush(true);
        Need(Load(f)==value);
    }
    static FileStream Open(int i,bool write){
        string path=Path.Combine(Root,Files[i]+".vh");
        Need((File.GetAttributes(path)&FileAttributes.ReparsePoint)==0);
        return new FileStream(path,FileMode.Open,write?FileAccess.ReadWrite:FileAccess.Read,
            i==0?FileShare.None:FileShare.Read,4096,write?FileOptions.WriteThrough:FileOptions.None);
    }
    static string Image(){
        string file=typeof(Gate).Assembly.Location;
#if !LAB
        Need(Path.GetFileName(file)=="Gate.exe");
        ValidateAcl(File.GetAccessControl(file),-1);
#endif
        using(var h=SHA256.Create())using(var input=File.OpenRead(file))
            return BitConverter.ToString(h.ComputeHash(input)).Replace("-","");
    }
    static string Stamp(int pid){
        using(var p=Process.GetProcessById(pid))return pid+"."+p.StartTime.ToUniversalTime().Ticks;
    }
    static bool Alive(string stamp){
        try{return Stamp(int.Parse(stamp.Split('.')[0]))==stamp;}catch{return false;}
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PerformanceInfo{
        public int size;
        public UIntPtr total,limit,peak,ram,available,cache,kernel,paged,nonpaged,pageSize;
        public uint handles,processes,threads;
    }
    [DllImport("psapi.dll")] static extern bool GetPerformanceInfo(out PerformanceInfo p,int size);
    [DllImport("kernel32.dll")] static extern SafeFileHandle CreateMemoryResourceNotification(int type);
    [DllImport("kernel32.dll")] static extern bool QueryMemoryResourceNotification(SafeFileHandle h,out bool low);
    static bool Capacity(int r,bool cold){
        // Additional checks apply ONLY while the other VM is confirmed idle.
        // 5 GiB post-start reserve (Linux cold 9 - 4); 1 GiB provisional
        // cold margin (9 - 4 - 4). Recalibrate on an independent loaded host.
        long need=(5+(cold?(r==0?5:9):0))*GiB;
#if LAB
        long free=long.Parse(Environment.GetEnvironmentVariable("LAB_FREE"));
        long commit=long.Parse(Environment.GetEnvironmentVariable("LAB_COMMIT"));
        long disk=long.Parse(Environment.GetEnvironmentVariable("LAB_DISK"));
#else
        using(var h=CreateMemoryResourceNotification(0)){
            bool low;
            if(h.IsInvalid || !QueryMemoryResourceNotification(h,out low)||low)return false;
        }
        PerformanceInfo p;
        if(!GetPerformanceInfo(out p,Marshal.SizeOf(typeof(PerformanceInfo))))return false;
        long unit=(long)p.pageSize.ToUInt64();
        long free=checked((long)p.available.ToUInt64()*unit);
        long commit=checked(((long)p.limit.ToUInt64()-(long)p.total.ToUInt64())*unit);
        long disk=new DriveInfo("D").TotalFreeSpace;
#endif
        return free>=need && commit>=need && disk>=60*GiB;
    }
    // Record fields: installation, role, boot, revision, stage, lifecycle,
    // generation/session binding, controller process stamp, fixed file identity.
    static string Decide(int r,string op,string token,string link,int pid,string image,FileStream guard){
        int p=1-r;
        bool probe=op=="probe"||op=="serial"||op=="view";
        bool init=op=="init";
        bool sys=IsSystem();
        bool installer=init && new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
        Need(probe || sys || installer || Controller(r));
        string boot=Boot(),fileId=Plain(guard,0);
        string[] head=init?new[]{Guid.NewGuid().ToString("N"),fileId,"","",boot,token,link,image}:Load(guard).Split('|');
        Need(head.Length==8 && head[7]==image && head[1]==fileId && Regex.IsMatch(head[0],"^[0-9a-f]{32}$"));
        Need(Guid.ParseExact(head[5],"D")!=Guid.Empty && Guid.ParseExact(head[6],"D")!=Guid.Empty && head[5]!=head[6]);
        string[][] rows=new string[2][];
        for(int i=0;i<2;i++){
            using(var f=Open(i+1,init)){
                string id=Plain(f,i+1);
                if(init){
                    Need((sys||installer) && guard.Length==0 && f.Length==0);
                    Store(f,String.Join("|",head[0],Roles[i],boot,"0","off","-","-","-",id));
                    head[2+i]=Hash(Load(f));
                }
                string raw=Load(f);
                Need(Hash(raw)==head[i+2]);
                var v=rows[i]=raw.Split('|');
                Need(v.Length==9 && v[0]==head[0] && v[1]==Roles[i] && v[8]==id);
                Need(Array.IndexOf(new[]{"off","busy","idle","closing","stop","blocked"},v[4])>=0);
                // Only a clean OFF receipt can survive a normal host reboot. No
                // live lease survives it; the original VM checks still run before power.
                if(v[2]!=boot && v[4]!="off")return "FENCED";
            }
        }
        if(init){Store(guard,String.Join("|",head));return "OK";}
        var a=rows[r];var b=rows[p];
        string mode=a[4],peer=b[4];
        // A stale boot may only be renewed after the two previously clean
        // guests were independently observed OFF by the fixed SYSTEM entry.
        if(head[4]!=boot){
            Need(mode=="off" && peer=="off");
            if(probe)return "OK"; // routing hint, never an admission
            if(r==0 && op=="reserve" && Controller(r))return "REBOOT";
            Need(sys && op=="boot");
            if(link!=head[0]+"."+boot)return "RECHECK:"+head[5]+":"+head[6]+":"+head[0]+"."+boot;
            head[4]=boot;
            Store(guard,String.Join("|",head));
        }
        if(op=="boot"){Need(sys);return "OK";}
        bool cold=mode=="off";
        bool writer=Controller(r);
        bool owned=a[5]==token && (sys || (writer && a[7]==Stamp(pid)));
        if(!probe)Need(Regex.IsMatch(token,@"^[a-zA-Z0-9.-]{1,128}$")&&Regex.IsMatch(link,@"^[a-zA-Z0-9.-]{1,128}$"));
        if(op=="view")return mode.ToUpperInvariant();
        if(op=="cancel"){
            // SYSTEM may discard only its own pre-G1 reservation before any effect.
            Need(r==1 && sys && owned && mode=="busy" && a[6]=="-");
            a[4]="off";a[7]="-";
        }else if(op=="block"){
            Need(!cold && owned);a[4]="blocked";
        }else if(op=="stop" || op=="closing"){
            Need(owned && (mode=="idle"||mode=="busy"||mode=="closing"||mode=="stop"));
            Need(op!="stop" || (r==0 && writer));
            a[4]=op;
        }else if(op=="off"){
            Need(sys && owned && (r==0?mode=="stop":mode=="closing"));
            a[4]="off";a[7]="-";
        }else if(op=="bind"){
            Need(r==1 && writer && mode=="busy" && a[5]==token && a[6]=="-" && link!="-");
            a[6]=link;a[7]=Stamp(pid);
        }else if(op=="idle"){
            Need(writer && owned && mode=="busy" && a[6]==link);
            a[4]="idle";
        }else{
            if(op=="power")Need(sys && owned && mode=="busy");
            if(mode=="blocked"||peer=="blocked")return "FENCED";
            if(op=="reserve" && !cold)return "FENCED";
            if(mode=="closing"||mode=="stop"||peer=="closing"||peer=="stop")return "WAIT";
            if(peer=="busy")return "WAIT";
            if(peer=="idle"){
                if(op=="serial" || op=="session" || !Alive(b[7]))return "WAIT";
                // Callers resolve Hyper-V state outside the lock and return
                // the exact observed record revision. Recheck both records here.
                if(op=="power" && link!="verified."+b[3])
                    return "VERIFY:"+head[5+p]+":"+b[3];
                try{if(!Capacity(r,cold||op=="power"))return "CAPACITY";}catch{return "CAPACITY";}
            }
            if(probe)return "OK";
            if(op=="reserve"){
                Need(cold && ((r==1 && sys)||(r==0 && writer)));
                Need(a[5]!=token);
                if(r==0 && a[6]!="-")Need(long.Parse(link)>long.Parse(a[6]));
                a[4]="busy";a[5]=token;a[6]=link;a[7]=Stamp(pid);
            }else{
                Need(owned && (sys || a[6]==link));
                if(op=="session"){Need(writer && r==1 && (mode=="busy"||mode=="idle"));return "OK";}
                if(op=="enter"){
                    Need(writer && (mode=="busy"||mode=="idle"));
                    if(mode=="busy")return "OK";
                    a[4]="busy";
                }else{
                    Need((op=="check"||op=="power") && mode=="busy");
                    return "OK";
                }
            }
        }
        a[2]=boot;a[3]=checked(long.Parse(a[3])+1).ToString();
        // Under the exclusive handle readers see either the verified new pair
        // or a mismatch (closed), never a partially published permission.
        using(var f=Open(r+1,true)){
            Need(Plain(f,r+1)==a[8] && Hash(Load(f))==head[2+r]);
            Store(f,String.Join("|",a));
#if LAB
            if(Environment.GetEnvironmentVariable("LAB_CRASH")=="between")Environment.Exit(28);
#endif
            head[2+r]=Hash(Load(f));
        }
        Store(guard,String.Join("|",head));
        return "OK";
    }
    static string Invoke(string[] args){
        Need(args.Length==5);
        int r=Array.IndexOf(Roles,args[0]);Need(r>=0);
#if !LAB
        Need(Root==Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"VirtualHypoV3-Handoff"));
        ValidateAcl(Directory.GetAccessControl(Root),-1);
#endif
        Need((File.GetAttributes(Root)&FileAttributes.ReparsePoint)==0);
        bool read=args[1]=="probe"||args[1]=="serial"||args[1]=="view";
        string image=Image();
        var wait=Stopwatch.StartNew();
        FileStream gate;
        for(;;){
            try{gate=Open(0,!read);break;}
            catch(IOException ex){
                if((ex.HResult&65535)!=32)throw;
                if(wait.ElapsedMilliseconds>=800)return "CONTENDED";
                Thread.Sleep(12);
            }
        }
        using(gate){
#if LAB
            if(args[1]=="kill")Environment.Exit(27);
#endif
            return Decide(r,args[1],args[2],args[3],int.Parse(args[4]),image,gate);
        }
    }
    static int Main(string[] args){
        try{Console.WriteLine(Invoke(args));return 0;}
        catch{Console.WriteLine("FENCED");return 2;}
    }
}
