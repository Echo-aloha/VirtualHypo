// Installer-only SCM configuration. No command or reboot action is accepted.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace VirtualHypo.Dev {
 public static class Recovery {
  [StructLayout(LayoutKind.Sequential)] struct Action {internal int kind,delay;}
  [StructLayout(LayoutKind.Sequential)] struct Actions {
   internal uint reset;
   internal IntPtr reboot,command;
   internal uint count;
   internal IntPtr actions;
  }
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr OpenSCManager(string host,string db,int access);
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr OpenService(IntPtr manager,string name,int access);
  [DllImport("advapi32.dll",SetLastError=true)] static extern bool CloseServiceHandle(IntPtr handle);
  [DllImport("advapi32.dll",EntryPoint="ChangeServiceConfig2W",SetLastError=true)]
  static extern bool Set(IntPtr service,int level,ref Actions actions);
  [DllImport("advapi32.dll",EntryPoint="QueryServiceConfig2W",SetLastError=true)]
  static extern bool Query(IntPtr service,int level,IntPtr output,int size,out int required);
  static void Check(bool ok){if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error());}
  public static void Configure(string name,bool install){
   if(name!="VirtualHypoV3-A2-Linux" && name!="VirtualHypoV3-A2-Windows")throw new ArgumentException();
   IntPtr m=OpenSCManager(null,null,1),s=IntPtr.Zero,buf=IntPtr.Zero;
   Check(m!=IntPtr.Zero);
   try{
    s=OpenService(m,name,install?0x13:1); Check(s!=IntPtr.Zero);
    var a=new[]{new Action{kind=1,delay=5000},new Action{kind=1,delay=20000},new Action()};
    int size=Marshal.SizeOf<Action>();
    buf=Marshal.AllocHGlobal(4096);
    if(install){
     for(int i=0;i<3;i++)Marshal.StructureToPtr(a[i],buf+i*size,false);
     var v=new Actions{reset=86400,count=3,actions=buf};
     Check(Set(s,2,ref v));
    }
    Check(Query(s,2,buf,4096,out _));
    var r=Marshal.PtrToStructure<Actions>(buf);
    if(r.count!=3 || r.reset!=86400 || r.actions==IntPtr.Zero ||
       !string.IsNullOrEmpty(Marshal.PtrToStringUni(r.command)))throw new InvalidOperationException("POLICY");
    for(int i=0;i<3;i++){
     var x=Marshal.PtrToStructure<Action>(r.actions+i*size);
     if(x.kind!=a[i].kind || x.delay!=a[i].delay)throw new InvalidOperationException("BACKOFF");
    }
   }finally{
    if(buf!=IntPtr.Zero)Marshal.FreeHGlobal(buf);
    if(s!=IntPtr.Zero)CloseServiceHandle(s);
    CloseServiceHandle(m);
   }
  }
 }
}
