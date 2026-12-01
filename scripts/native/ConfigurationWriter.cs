using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// Fixed native protocol. Content is JSON stdin data, never shell source.
// Pin EVERY ancestor without FILE_SHARE_DELETE; reject every reparse-point type by handle.
class ConfigurationWriter {
  [StructLayout(LayoutKind.Sequential)] struct Info {
    public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;
    public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle handle,int infoClass,IntPtr info,uint size);
  static void Rename(SafeFileHandle handle,string target,bool replace) {
    var name=Encoding.Unicode.GetBytes(target);int rootOffset=IntPtr.Size==8?8:4;int lengthOffset=rootOffset+IntPtr.Size;int nameOffset=lengthOffset+4;
    var buffer=Marshal.AllocHGlobal(nameOffset+name.Length+2);
    try {
      for(int index=0;index<nameOffset;index++)Marshal.WriteByte(buffer,index,0);
      Marshal.WriteByte(buffer,0,(byte)(replace?1:0));Marshal.WriteIntPtr(buffer,rootOffset,IntPtr.Zero);
      Marshal.WriteInt32(buffer,lengthOffset,name.Length);Marshal.Copy(name,0,IntPtr.Add(buffer,nameOffset),name.Length);
      Marshal.WriteInt16(buffer,nameOffset+name.Length,0);
      // FileRenameInfo changes the destination directory entry; it does not open/truncate its referent.
      if(!SetFileInformationByHandle(handle,3,buffer,(uint)(nameOffset+name.Length+2)))Fail("atomic_rename_refused_e"+Marshal.GetLastWin32Error());
    } finally {Marshal.FreeHGlobal(buffer);}
  }
  static void Fail(string code) {throw new InvalidOperationException(code);}
  static string Hash(byte[] bytes) {using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
  static byte[] Read(string target) {
    using(var handle=CreateFile(target,0x80000000,1|4,IntPtr.Zero,3,0x00200000,IntPtr.Zero)) {
      Info info=new Info();if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info))Fail("file_unavailable_e"+Marshal.GetLastWin32Error());
      if((info.Attributes&0x400)!=0||(info.Attributes&0x10)!=0||info.Links!=1)Fail("file_identity_denied");
      if(info.SizeHigh!=0||info.SizeLow>1024*1024)Fail("file_size_denied");
      using(var stream=new FileStream(handle,FileAccess.Read))using(var memory=new MemoryStream()) {
        var buffer=new byte[8192];int count;
        while((count=stream.Read(buffer,0,buffer.Length))>0){memory.Write(buffer,0,count);if(memory.Length>1024*1024)Fail("file_size_denied");}
        return memory.ToArray();
      }
    }
  }
  static void Check(string target,string expected) {
    if(expected==null) {if(File.Exists(target)||Directory.Exists(target))Fail("proposal_stale");}
    else if(!File.Exists(target)||Hash(Read(target))!=expected)Fail("proposal_stale");
  }
  static int Main() {
    var handles=new List<SafeFileHandle>();string temporary=null;
    try {
      var input=Console.In.ReadToEnd();if(input.Length>8*1024*1024)Fail("body_too_large");
      var serializer=new JavaScriptSerializer();serializer.MaxJsonLength=8*1024*1024;
      var data=serializer.Deserialize<Dictionary<string,object>>(input);
      var root=(string)data["root"];var relative=(string)data["relative"];var expected=(string)data["expected"];var after=(string)data["after"];
      if(!Regex.IsMatch(root,@"^[A-Za-z]:\\")||root.Contains("..")||root.Substring(2).Contains(":"))Fail("path_denied");
      if(!Regex.IsMatch(relative,@"^(?:\.claude/)?(?:agents/(?:[a-zA-Z0-9_ .-]+/)*[a-zA-Z0-9_ .-]+\.md|skills/(?:[a-zA-Z0-9_ .-]+/)+[a-zA-Z0-9_ .-]+\.md)$")&&relative!=".claude/settings.local.json")Fail("path_denied");
      if(relative.Contains(".."))Fail("path_denied");
      root=Path.GetFullPath(root);var target=Path.GetFullPath(Path.Combine(root,relative));
      if(!target.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))Fail("path_denied");
      var parent=Path.GetDirectoryName(target);var drive=Path.GetPathRoot(parent);var current=drive;
      var segments=parent.Substring(drive.Length).Split(new char[]{'\\'},StringSplitOptions.RemoveEmptyEntries);
      for(int index=-1;index<segments.Length;index++) {
        if(index>=0)current=Path.Combine(current,segments[index]);
        if(!Directory.Exists(current)) {
          if(!current.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))Fail("root_changed");
          Directory.CreateDirectory(current);
        }
        var handle=CreateFile(current,0x80,1|2,IntPtr.Zero,3,0x02200000,IntPtr.Zero);Info info=new Info();
        if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)){handle.Dispose();Fail("directory_pin_failed");}
        if((info.Attributes&0x400)!=0||(info.Attributes&0x10)==0){handle.Dispose();Fail("link_denied");}
        handles.Add(handle);
      }
      Check(target,expected);
      if(after==null) {
        if(expected==null)Fail("file_unavailable");File.Delete(target);if(File.Exists(target))Fail("write_verification_failed");
      } else {
        var bytes=Encoding.UTF8.GetBytes(after);if(bytes.Length>1024*1024)Fail("file_size_denied");
        temporary=Path.Combine(parent,"acc-"+Guid.NewGuid().ToString("N")+".tmp");
        var acl=new FileSecurity();acl.SetAccessRuleProtection(true,false);acl.SetOwner(WindowsIdentity.GetCurrent().User);
        acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,FileSystemRights.FullControl,AccessControlType.Allow));
        using(var stream=new FileStream(temporary,FileMode.CreateNew,FileSystemRights.Write|FileSystemRights.Delete,FileShare.None,4096,FileOptions.None,acl)) {
          stream.Write(bytes,0,bytes.Length);stream.Flush(true);
          Check(target,expected);Rename(stream.SafeFileHandle,target,expected!=null);temporary=null;
        }
        if(Hash(Read(target))!=Hash(bytes))Fail("write_verification_failed");
      }
      Console.Write("{\"ok\":true}");return 0;
    } catch(Exception error) {
      var code=error is InvalidOperationException?error.Message:"native_write_refused";
      Console.Write("{\"error\":\""+Regex.Replace(code,@"[^a-z_0-9]","")+"\"}");return 1;
    } finally {
      if(temporary!=null)try{File.Delete(temporary);}catch{}
      for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();
    }
  }
}
