use super::*;
use std::sync::{mpsc, Mutex, TryLockError};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use windows::{
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Storage::Streams::{
        Buffer, DataReader, DataWriter, InMemoryRandomAccessStream, InputStreamOptions,
    },
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

const INVALID: &str = "mail_preview_invalid";
const LARGE: &str = "mail_preview_too_large";
// Bound both the running job and a single short overlap across mail accounts.
static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
static RENDER: Mutex<()> = Mutex::new(());

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: created only after successful initialization on this worker thread.
        unsafe { RoUninitialize() };
    }
}

pub(super) fn render(bytes: &[u8], stop: &CancellationToken) -> Result<Value, &'static str> {
    if !bytes.starts_with(b"%PDF-") {
        return Err(INVALID);
    }
    let slot = SLOTS.try_acquire().map_err(|_| INVALID)?;
    let worker_stop = stop.child_token();
    let pending = worker_stop.clone();
    let bytes = bytes.to_vec();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("mail-pdf".into())
        .spawn(move || {
            // Keep the slot until WinRT actually finishes, even after a caller timeout.
            let result = loop {
                if worker_stop.is_cancelled() {
                    break Err("mail_preview_cancelled");
                }
                match RENDER.try_lock() {
                    Ok(_guard) => break rasterize(&bytes, &worker_stop),
                    Err(TryLockError::Poisoned(_)) => break Err(INVALID),
                    Err(TryLockError::WouldBlock) => {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                }
            };
            drop(slot);
            let _ = tx.send(result);
        })
        .map_err(|_| INVALID)?;
    let result = rx.recv_timeout(Duration::from_secs(12));
    pending.cancel();
    check_active(stop)?;
    result.map_err(|_| INVALID)?
}

fn check_active(stop: &CancellationToken) -> Result<(), &'static str> {
    if stop.is_cancelled() {
        return Err("mail_preview_cancelled");
    }
    Ok(())
}

fn rasterize(bytes: &[u8], stop: &CancellationToken) -> Result<Value, &'static str> {
    check_active(stop)?;
    let invalid = |_: windows::core::Error| INVALID;
    // SAFETY: this dedicated worker has no existing apartment. Drop balances initialization.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(invalid)?;
    let _apartment = Apartment;
    let input = InMemoryRandomAccessStream::new().map_err(invalid)?;
    let writer = DataWriter::new().map_err(invalid)?;
    writer.WriteBytes(bytes).map_err(invalid)?;
    let buffer = writer.DetachBuffer().map_err(invalid)?;
    if input
        .WriteAsync(&buffer)
        .and_then(|op| op.get())
        .map_err(invalid)? as usize
        != bytes.len()
    {
        return Err(INVALID);
    }
    input.Seek(0).map_err(invalid)?;
    let doc = PdfDocument::LoadFromStreamAsync(&input)
        .and_then(|op| op.get())
        .map_err(invalid)?;
    let count = doc.PageCount().map_err(invalid)?;
    let mut pages = Vec::new();
    let mut budget = 4 * LIMIT;
    for index in 0..count.min(6) {
        check_active(stop)?;
        let page = doc.GetPage(index).map_err(invalid)?;
        let size = page.Size().map_err(invalid)?;
        if ![size.Width, size.Height]
            .iter()
            .all(|v| (1.0..=32768.0).contains(v))
        {
            return Err(LARGE);
        }
        let scale = 1024.0 / size.Width.max(size.Height);
        let options = PdfPageRenderOptions::new().map_err(invalid)?;
        options
            .SetDestinationWidth((size.Width * scale).round().max(1.0) as u32)
            .map_err(invalid)?;
        options
            .SetDestinationHeight((size.Height * scale).round().max(1.0) as u32)
            .map_err(invalid)?;
        let output = InMemoryRandomAccessStream::new().map_err(invalid)?;
        page.RenderWithOptionsToStreamAsync(&output, &options)
            .and_then(|op| op.get())
            .map_err(invalid)?;
        page.Close().map_err(invalid)?;
        check_active(stop)?;
        let len = output.Size().map_err(invalid)?;
        if len > budget {
            if pages.is_empty() {
                return Err(LARGE);
            }
            break;
        }
        budget -= len;
        output.Seek(0).map_err(invalid)?;
        let buf = Buffer::Create(len as u32).map_err(invalid)?;
        let filled = output
            .ReadAsync(&buf, len as u32, InputStreamOptions::None)
            .and_then(|op| op.get())
            .map_err(invalid)?;
        let mut png = vec![0; len as usize];
        DataReader::FromBuffer(&filled)
            .and_then(|reader| reader.ReadBytes(&mut png))
            .map_err(invalid)?;
        if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(INVALID);
        }
        pages.push(STANDARD.encode(png));
    }
    if pages.is_empty() {
        return Err(INVALID);
    }
    Ok(json!({"kind":"pdf","pages":pages,"pageCount":count}))
}

#[test]
fn renders_bounded_static_pages_from_memory() {
    use std::fmt::Write;
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = vec![];
    let mut object = |body: String| {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{body}\nendobj", offsets.len()).unwrap();
    };
    object("<< /Type /Catalog /Pages 2 0 R >>".into());
    object("<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R 8 0 R 9 0 R] /Count 7 >>".into());
    for _ in 0..7 {
        object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << >> /Contents 10 0 R >>".into());
    }
    let paint = "1 0 0 rg 0 0 200 100 re f\n";
    object(format!(
        "<< /Length {} >>\nstream\n{paint}endstream",
        paint.len()
    ));
    let xref = pdf.len();
    pdf.push_str("xref\n0 11\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Root 1 0 R /Size 11 >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    let format = Format::select("invoice.PDF", pdf.len() as u64).unwrap();
    assert!(format.render(b"<html>").is_err());
    assert!(format.render(b"%PDF-broken").is_err());
    // Another account's valid PDF must not be treated as corrupt during a short overlap.
    let busy = RENDER.lock().unwrap();
    let running = SLOTS.try_acquire().unwrap();
    let cancelled = CancellationToken::new();
    let worker = cancelled.clone();
    let discarded = pdf.clone();
    let previous = std::thread::spawn(move || format.render_active(discarded.as_bytes(), &worker));
    let started = std::time::Instant::now();
    while SLOTS.available_permits() != 0 {
        assert!(started.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(format.render(pdf.as_bytes()), Err(INVALID));
    cancelled.cancel();
    assert_eq!(previous.join().unwrap(), Err("mail_preview_cancelled"));
    let (tx, rx) = mpsc::channel();
    let next = std::thread::spawn(move || {
        tx.send(format.render(pdf.as_bytes())).unwrap();
    });
    assert!(matches!(
        rx.recv_timeout(Duration::from_millis(200)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    drop(busy);
    drop(running);
    let result = rx.recv_timeout(Duration::from_secs(15)).unwrap().unwrap();
    next.join().unwrap();
    assert_eq!(result["pageCount"], 7);
    assert_eq!(result["pages"].as_array().unwrap().len(), 6);
    let png = STANDARD
        .decode(result["pages"][0].as_str().unwrap())
        .unwrap();
    let image = image::load_from_memory(&png).unwrap().to_rgb8();
    assert_eq!(image.dimensions(), (1024, 512));
    assert_eq!(image.get_pixel(500, 250).0, [255, 0, 0]);
}
