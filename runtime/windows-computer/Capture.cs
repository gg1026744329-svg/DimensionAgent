using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;

namespace Dimension.Computer {
internal static class Capture {
    [ComImport,Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ItemFactory { IntPtr CreateForWindow(IntPtr hwnd,ref Guid iid); IntPtr CreateForMonitor(IntPtr monitor,ref Guid iid); }
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter,uint driver,IntPtr software,
        uint flags,IntPtr levels,uint count,uint sdk,out IntPtr device,out uint level,out IntPtr context);
    [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi,out IntPtr inspectable);
    static IDirect3DDevice Device() {
        IntPtr native=IntPtr.Zero,context=IntPtr.Zero,dxgi=IntPtr.Zero,inspectable=IntPtr.Zero;uint level;
        try {
            Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero,1,IntPtr.Zero,32,IntPtr.Zero,0,7,out native,out level,out context));
            var iid=new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(native,ref iid,out dxgi));
            Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi,out inspectable));
            return (IDirect3DDevice)Marshal.GetObjectForIUnknown(inspectable);
        } finally { foreach(var p in new[]{inspectable,dxgi,context,native}) if(p!=IntPtr.Zero)Marshal.Release(p); }
    }
    static Bitmap GraphicsCapture(IntPtr hwnd,Rectangle client) {
        if(!GraphicsCaptureSession.IsSupported())throw new NotSupportedException();
        var factory=(ItemFactory)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
        var iid=new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
        var ptr=factory.CreateForWindow(hwnd,ref iid);GraphicsCaptureItem item;
        try {item=(GraphicsCaptureItem)Marshal.GetObjectForIUnknown(ptr);}finally{Marshal.Release(ptr);}
        var size=item.Size;
        if(size.Width<2 || size.Height<2 || (long)size.Width*size.Height>32000000)throw new Refusal("capture_size_unsupported");
        using(var device=Device())
        using(var pool=Direct3D11CaptureFramePool.CreateFreeThreaded(device,DirectXPixelFormat.B8G8R8A8UIntNormalized,2,size))
        using(var session=pool.CreateCaptureSession(item)) {
            if(Windows.Foundation.Metadata.ApiInformation.IsPropertyPresent(
                "Windows.Graphics.Capture.GraphicsCaptureSession","IsCursorCaptureEnabled"))
                session.IsCursorCaptureEnabled=false;
            session.StartCapture();
            var timeout=Stopwatch.StartNew();
            while(timeout.ElapsedMilliseconds<2200){
                using(var frame=pool.TryGetNextFrame()){
                    if(frame==null){Thread.Sleep(16);continue;}
                    var full=frame.ContentSize;
                    if(full.Width!=size.Width || full.Height!=size.Height)throw new Refusal("window_changed");
                    Native.Rect bounds;
                    if(Native.DwmGetWindowAttribute(hwnd,9,out bounds,16)!=0 || bounds.R-bounds.L!=full.Width || bounds.B-bounds.T!=full.Height){
                        if(!Native.GetWindowRect(hwnd,out bounds)||bounds.R-bounds.L!=full.Width||bounds.B-bounds.T!=full.Height)throw new NotSupportedException();
                    }
                    var crop=new Rectangle(client.Left-bounds.L,client.Top-bounds.T,client.Width,client.Height);
                    if(!new Rectangle(0,0,full.Width,full.Height).Contains(crop))throw new NotSupportedException();
                    var op=SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface,BitmapAlphaMode.Premultiplied).AsTask();
                    if(!op.Wait(2500))throw new TimeoutException();
                    using(var sw=op.Result){
                        var bytes=new byte[checked(full.Width*full.Height*4)];
                        sw.CopyToBuffer(bytes.AsBuffer());
                        var result=new Bitmap(crop.Width,crop.Height,PixelFormat.Format32bppRgb);
                        var data=result.LockBits(new Rectangle(0,0,crop.Width,crop.Height),ImageLockMode.WriteOnly,PixelFormat.Format32bppRgb);
                        try {for(int y=0;y<crop.Height;y++)Marshal.Copy(bytes,((crop.Y+y)*full.Width+crop.X)*4,
                                IntPtr.Add(data.Scan0,y*data.Stride),crop.Width*4);}
                        finally {result.UnlockBits(data);}
                        return result;
                    }
                }
            }
            throw new TimeoutException();
        }
    }
    static Bitmap WindowPrint(IntPtr hwnd,Rectangle client) {
        var bmp=new Bitmap(client.Width,client.Height,PixelFormat.Format32bppRgb);
        using(var g=Graphics.FromImage(bmp)){
            var dc=g.GetHdc();bool ok;
            try {ok=Native.PrintWindow(hwnd,dc,3);}finally{g.ReleaseHdc(dc);}
            if(!ok){bmp.Dispose();throw new Refusal("window_capture_unavailable");}
        }
        return bmp;
    }
    internal static byte[] Read(IntPtr hwnd,Rectangle rect,out int width,out int height,out string method) {
        Bitmap raw;
        try {raw=GraphicsCapture(hwnd,rect);method="Windows.Graphics.Capture";}
        catch(Refusal){throw;}
        catch(Exception){raw=WindowPrint(hwnd,rect);method="PrintWindow";}
        using(raw){
            double scale=Math.Min(1.0,1280.0/Math.Max(rect.Width,rect.Height));
            width=Math.Max(1,(int)Math.Round(rect.Width*scale));height=Math.Max(1,(int)Math.Round(rect.Height*scale));
            using(var scaled=new Bitmap(width,height,PixelFormat.Format24bppRgb))
            using(var g=Graphics.FromImage(scaled))
            using(var bytes=new MemoryStream()){
                g.InterpolationMode=InterpolationMode.HighQualityBilinear;
                g.DrawImage(raw,new Rectangle(0,0,width,height));
                scaled.Save(bytes,ImageFormat.Png);
                return bytes.ToArray();
            }
        }
    }
}
}
