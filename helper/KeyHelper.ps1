# Persistent key-sending helper. Spoken to over stdin/stdout by the Electron main process.
# Commands:
#   list                -> enumerate visible top-level windows
#   target <hwnd>       -> set target window
#   mode post|input     -> post = PostMessage (background/shadow), input = SendInput (needs focus)
#   d <vk> / u <vk>     -> key down / key up
#   releaseall          -> key up for everything currently held
#   ping                -> PONG

$src = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class KeyHelper
{
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    // Union padded to 32 bytes so INPUT matches the native x64 size (40 bytes).
    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public long pad1; [FieldOffset(8)] public long pad2; [FieldOffset(16)] public long pad3; [FieldOffset(24)] public long pad4; }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);

    const uint WM_KEYDOWN = 0x0100;
    const uint WM_KEYUP = 0x0101;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_SCANCODE = 0x0008;

    static IntPtr target = IntPtr.Zero;
    static string mode = "post";
    static HashSet<int> held = new HashSet<int>();
    static TextWriter outw;

    static void SendKey(int vk, bool down)
    {
        uint scan = MapVirtualKey((uint)vk, 0);
        if (mode == "post")
        {
            if (target == IntPtr.Zero || !IsWindow(target)) return;
            long lp;
            if (down) lp = 1L | ((long)scan << 16);
            else lp = 1L | ((long)scan << 16) | 0xC0000000L;
            PostMessage(target, down ? WM_KEYDOWN : WM_KEYUP, new IntPtr(vk), new IntPtr(lp));
        }
        else
        {
            // Safety: in SendInput mode only send when the game window is focused,
            // so we never type into other applications.
            if (target != IntPtr.Zero && GetForegroundWindow() != target) return;
            INPUT[] arr = new INPUT[1];
            arr[0].type = 1; // INPUT_KEYBOARD
            arr[0].u.ki.wVk = 0;
            arr[0].u.ki.wScan = (ushort)scan;
            arr[0].u.ki.dwFlags = KEYEVENTF_SCANCODE | (down ? 0u : KEYEVENTF_KEYUP);
            SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));
        }
        if (down) held.Add(vk); else held.Remove(vk);
    }

    static void ListWindows()
    {
        EnumWindows(delegate(IntPtr hWnd, IntPtr lp)
        {
            if (!IsWindowVisible(hWnd)) return true;
            int len = GetWindowTextLength(hWnd);
            if (len == 0) return true;
            StringBuilder sb = new StringBuilder(len + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string proc = "";
            try { proc = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
            outw.WriteLine("WIN|" + hWnd.ToInt64() + "|" + pid + "|" + proc + "|" + sb.ToString());
            return true;
        }, IntPtr.Zero);
        outw.WriteLine("ENDLIST");
    }

    public static void Run()
    {
        StreamReader inr = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        outw = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        ((StreamWriter)outw).AutoFlush = true;
        outw.WriteLine("READY");
        string line;
        while ((line = inr.ReadLine()) != null)
        {
            try
            {
                string[] p = line.Split(' ');
                switch (p[0])
                {
                    case "d": SendKey(int.Parse(p[1]), true); break;
                    case "u": SendKey(int.Parse(p[1]), false); break;
                    case "list": ListWindows(); break;
                    case "target": target = new IntPtr(long.Parse(p[1])); outw.WriteLine("OK"); break;
                    case "mode": mode = p[1]; outw.WriteLine("OK"); break;
                    case "releaseall":
                        foreach (int vk in new List<int>(held)) SendKey(vk, false);
                        outw.WriteLine("OK");
                        break;
                    case "ping": outw.WriteLine("PONG"); break;
                    case "quit": return;
                }
            }
            catch (Exception ex) { outw.WriteLine("ERR " + ex.Message); }
        }
    }
}
"@

Add-Type -TypeDefinition $src -Language CSharp
[KeyHelper]::Run()
