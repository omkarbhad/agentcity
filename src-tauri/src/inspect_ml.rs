use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

const MAX_HEADER_BYTES: u64 = 32 * 1024 * 1024; // 32 MiB
const MAX_NPY_HEADER_BYTES: u64 = 1024 * 1024; // 1 MiB
const MAX_TENSORS: usize = 2_000;
const MAX_NPZ_ENTRIES: usize = 500;
const MAX_METADATA_ENTRIES: usize = 60;
const MAX_GGUF_KEY_BYTES: u64 = 4096;
const MAX_GGUF_STR_PREVIEW: usize = 256;
const MAX_GGUF_KV_SCAN: u64 = 100_000;
const MAX_GGUF_TENSOR_SCAN: u64 = 100_000;
const MAX_GGUF_DIMS: u32 = 16;
const MAX_GGUF_ARRAY_DEPTH: u8 = 4;
const MAX_THRIFT_DEPTH: u8 = 32;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TensorEntry {
    pub name: String,
    pub dtype: String,
    pub shape: Vec<u64>,
    pub elements: u64,
    pub byte_size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TensorMetaPair {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TensorInspectResult {
    pub format: String,
    pub file_size: u64,
    pub tensor_count: usize,
    pub total_params: u64,
    pub truncated: bool,
    pub metadata: Vec<TensorMetaPair>,
    pub tensors: Vec<TensorEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HexInspectResult {
    pub file_size: u64,
    pub offset: u64,
    pub bytes: Vec<u8>,
    pub magic_label: Option<String>,
}

pub fn inspect_tensor_file(canonical: &Path) -> Result<TensorInspectResult, String> {
    let mut file = File::open(canonical).map_err(|e| format!("Failed to open file: {e}"))?;
    let file_size = file
        .metadata()
        .map_err(|e| format!("Failed to read file metadata: {e}"))?
        .len();

    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "safetensors" => inspect_safetensors(&mut file, file_size),
        "gguf" => inspect_gguf(file, file_size),
        "npy" => {
            let name = canonical
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("array")
                .to_string();
            inspect_npy(&mut file, file_size, name)
        }
        "npz" => inspect_npz(file, file_size),
        "parquet" => inspect_parquet(&mut file, file_size),
        _ => {
            // Fallback to magic-byte sniffing if extension is absent or unrecognized.
            let mut magic = [0u8; 8];
            let n = file
                .read(&mut magic)
                .map_err(|e| format!("Failed to read file header: {e}"))?;
            file.seek(SeekFrom::Start(0))
                .map_err(|e| format!("Failed to rewind file: {e}"))?;
            let head = &magic[..n];
            if head.starts_with(b"GGUF") {
                inspect_gguf(file, file_size)
            } else if head.starts_with(b"\x93NUMPY") {
                let name = canonical
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("array")
                    .to_string();
                inspect_npy(&mut file, file_size, name)
            } else if head.starts_with(b"PAR1") {
                inspect_parquet(&mut file, file_size)
            } else if head.starts_with(b"PK\x03\x04") {
                inspect_npz(file, file_size)
            } else {
                Err(format!(
                    "Unsupported tensor/data format for '{}'",
                    canonical.display()
                ))
            }
        }
    }
}

pub fn inspect_hex_file(
    canonical: &Path,
    offset: u64,
    length: usize,
) -> Result<HexInspectResult, String> {
    let mut file = File::open(canonical).map_err(|e| format!("Failed to open file: {e}"))?;
    let file_size = file
        .metadata()
        .map_err(|e| format!("Failed to read file metadata: {e}"))?
        .len();

    let read_len = length.clamp(256, 16_384);

    // Always inspect the start of the file for magic-byte classification.
    let mut head = [0u8; 32];
    let head_len = file
        .read(&mut head)
        .map_err(|e| format!("Failed to read file header: {e}"))?;
    let magic_label = detect_magic_label(&head[..head_len]);

    if offset >= file_size {
        return Ok(HexInspectResult {
            file_size,
            offset,
            bytes: Vec::new(),
            magic_label,
        });
    }

    file.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("Failed to seek to offset {offset}: {e}"))?;

    let remaining = file_size.saturating_sub(offset);
    let to_read = (read_len as u64).min(remaining) as usize;
    let mut bytes = Vec::with_capacity(to_read);
    file.take(to_read as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read bytes at offset {offset}: {e}"))?;

    Ok(HexInspectResult {
        file_size,
        offset,
        bytes,
        magic_label,
    })
}

fn detect_magic_label(head: &[u8]) -> Option<String> {
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("PNG".to_string());
    }
    if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("JPEG".to_string());
    }
    if head.starts_with(b"%PDF-") {
        return Some("PDF".to_string());
    }
    if head.starts_with(b"PK\x03\x04")
        || head.starts_with(b"PK\x05\x06")
        || head.starts_with(b"PK\x07\x08")
    {
        return Some("ZIP/EPUB/DOCX".to_string());
    }
    if head.starts_with(b"SQLite format 3\0") {
        return Some("SQLite".to_string());
    }
    if head.starts_with(b"\x7fELF") {
        return Some("ELF".to_string());
    }
    if head.len() >= 4 {
        let m = &head[..4];
        if m == [0xFE, 0xED, 0xFA, 0xCE]
            || m == [0xCE, 0xFA, 0xED, 0xFE]
            || m == [0xFE, 0xED, 0xFA, 0xCF]
            || m == [0xCF, 0xFA, 0xED, 0xFE]
            || m == [0xCA, 0xFE, 0xBA, 0xBE]
            || m == [0xBE, 0xBA, 0xFE, 0xCA]
        {
            return Some("Mach-O".to_string());
        }
    }
    if head.starts_with(b"\0asm") {
        return Some("WebAssembly".to_string());
    }
    if head.starts_with(b"GGUF") {
        return Some("GGUF".to_string());
    }
    if head.starts_with(b"PAR1") {
        return Some("Parquet".to_string());
    }
    if head.starts_with(b"\x93NUMPY") {
        return Some("NumPy".to_string());
    }
    if head.starts_with(&[0x1F, 0x8B]) {
        return Some("GZIP".to_string());
    }
    if head.starts_with(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
        return Some("7z".to_string());
    }
    if head.starts_with(b"Rar!\x1a\x07") {
        return Some("RAR".to_string());
    }
    if head.len() >= 8 && &head[4..8] == b"ftyp" {
        return Some("MP4/MOV".to_string());
    }
    if head.len() >= 12 && &head[0..4] == b"RIFF" {
        if &head[8..12] == b"WAVE" {
            return Some("RIFF/WAV".to_string());
        }
        return Some("RIFF".to_string());
    }
    None
}

// ============================================================================
// SafeTensors
// ============================================================================

fn inspect_safetensors(file: &mut File, file_size: u64) -> Result<TensorInspectResult, String> {
    if file_size < 8 {
        return Err("File is too small to be a valid SafeTensors file".to_string());
    }

    let mut len_buf = [0u8; 8];
    file.read_exact(&mut len_buf)
        .map_err(|e| format!("Failed to read SafeTensors header length: {e}"))?;
    let header_len = u64::from_le_bytes(len_buf);

    if header_len == 0 || header_len > MAX_HEADER_BYTES {
        return Err(format!(
            "SafeTensors header length {header_len} exceeds safety limit ({MAX_HEADER_BYTES} bytes)"
        ));
    }
    let available = file_size.saturating_sub(8);
    if header_len > available {
        return Err(format!(
            "SafeTensors header length {header_len} exceeds remaining file size {available}"
        ));
    }

    let mut header_bytes = vec![0u8; header_len as usize];
    file.read_exact(&mut header_bytes)
        .map_err(|e| format!("Failed to read SafeTensors header: {e}"))?;

    let root: serde_json::Value = serde_json::from_slice(&header_bytes)
        .map_err(|e| format!("Failed to parse SafeTensors JSON header: {e}"))?;
    let obj = root
        .as_object()
        .ok_or_else(|| "SafeTensors header is not a JSON object".to_string())?;

    let mut metadata = Vec::new();
    let mut tensors = Vec::new();
    let mut dtype_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut total_params: u64 = 0;
    let mut tensor_count: usize = 0;
    let mut truncated = false;

    if let Some(meta_obj) = obj.get("__metadata__").and_then(|v| v.as_object()) {
        for (k, v) in meta_obj {
            if metadata.len() >= MAX_METADATA_ENTRIES {
                break;
            }
            let val_str = match v {
                serde_json::Value::String(s) => truncate_string(s, 512),
                other => truncate_string(&other.to_string(), 512),
            };
            metadata.push(TensorMetaPair {
                key: k.clone(),
                value: val_str,
            });
        }
    }

    for (name, val) in obj {
        if name == "__metadata__" {
            continue;
        }
        let Some(entry) = val.as_object() else {
            continue;
        };

        let dtype = entry
            .get("dtype")
            .and_then(|v| v.as_str())
            .unwrap_or("UNKNOWN")
            .to_string();

        let shape: Vec<u64> = entry
            .get("shape")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|v| v.as_u64()).collect())
            .unwrap_or_default();

        let elements = shape_elements(&shape);

        let byte_size = entry
            .get("data_offsets")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                if arr.len() == 2 {
                    let start = arr[0].as_u64()?;
                    let end = arr[1].as_u64()?;
                    Some(end.saturating_sub(start))
                } else {
                    None
                }
            })
            .unwrap_or_else(|| elements.saturating_mul(safetensors_dtype_bytes(&dtype)));

        *dtype_counts.entry(dtype.clone()).or_insert(0) += 1;
        total_params = total_params.saturating_add(elements);
        tensor_count = tensor_count.saturating_add(1);

        if tensors.len() < MAX_TENSORS {
            tensors.push(TensorEntry {
                name: name.clone(),
                dtype,
                shape,
                elements,
                byte_size,
            });
        } else {
            truncated = true;
        }
    }

    if !dtype_counts.is_empty() && metadata.len() < MAX_METADATA_ENTRIES {
        let summary = dtype_counts
            .iter()
            .map(|(dt, cnt)| format!("{dt}: {cnt}"))
            .collect::<Vec<_>>()
            .join(", ");
        metadata.push(TensorMetaPair {
            key: "dtypes".to_string(),
            value: summary,
        });
    }

    Ok(TensorInspectResult {
        format: "safetensors".to_string(),
        file_size,
        tensor_count,
        total_params,
        truncated,
        metadata,
        tensors,
    })
}

fn safetensors_dtype_bytes(dtype: &str) -> u64 {
    match dtype {
        "BOOL" | "U8" | "I8" | "F8_E5M2" | "F8_E4M3" => 1,
        "I16" | "U16" | "F16" | "BF16" => 2,
        "I32" | "U32" | "F32" => 4,
        "I64" | "U64" | "F64" => 8,
        _ => 0,
    }
}

// ============================================================================
// GGUF (v2 / v3)
// ============================================================================

fn inspect_gguf(file: File, file_size: u64) -> Result<TensorInspectResult, String> {
    if file_size < 24 {
        return Err("File is too small to be a valid GGUF file".to_string());
    }

    let mut reader = BufReader::new(file);

    let mut magic = [0u8; 4];
    reader
        .read_exact(&mut magic)
        .map_err(|e| format!("Failed to read GGUF magic: {e}"))?;
    if &magic != b"GGUF" {
        return Err("Invalid GGUF magic bytes".to_string());
    }

    let version = read_u32_le(&mut reader)?;
    if version != 2 && version != 3 {
        return Err(format!(
            "Unsupported GGUF version {version} (expected 2 or 3)"
        ));
    }

    let tensor_count_u64 = read_u64_le(&mut reader)?;
    let metadata_kv_count = read_u64_le(&mut reader)?;

    if metadata_kv_count > MAX_GGUF_KV_SCAN {
        return Err(format!(
            "GGUF metadata KV count {metadata_kv_count} exceeds safety limit ({MAX_GGUF_KV_SCAN})"
        ));
    }

    let mut metadata = Vec::new();
    metadata.push(TensorMetaPair {
        key: "gguf.version".to_string(),
        value: version.to_string(),
    });

    for _ in 0..metadata_kv_count {
        let key = read_gguf_string(&mut reader, MAX_GGUF_KEY_BYTES, file_size)?;
        let val_type = read_u32_le(&mut reader)?;
        let collect = metadata.len() < MAX_METADATA_ENTRIES;
        let formatted = read_gguf_value(&mut reader, val_type, collect, file_size, 0)?;
        if collect {
            metadata.push(TensorMetaPair {
                key,
                value: formatted,
            });
        }
    }

    let mut tensors = Vec::new();
    let mut total_params: u64 = 0;
    let mut truncated = false;
    let scan_limit = tensor_count_u64.min(MAX_GGUF_TENSOR_SCAN);

    for i in 0..scan_limit {
        let name = read_gguf_string(&mut reader, MAX_GGUF_KEY_BYTES, file_size)?;
        let n_dims = read_u32_le(&mut reader)?;
        if n_dims > MAX_GGUF_DIMS {
            return Err(format!(
                "GGUF tensor '{name}' has invalid dimension count {n_dims}"
            ));
        }

        let mut shape = Vec::with_capacity(n_dims as usize);
        for _ in 0..n_dims {
            shape.push(read_u64_le(&mut reader)?);
        }

        let ggml_type = read_u32_le(&mut reader)?;
        let _offset = read_u64_le(&mut reader)?;

        let elements = shape_elements(&shape);
        let (dtype, block_size, type_bytes) = ggml_type_info(ggml_type);
        let byte_size = if block_size > 0 && type_bytes > 0 {
            elements.div_ceil(block_size).saturating_mul(type_bytes)
        } else {
            0
        };

        total_params = total_params.saturating_add(elements);

        if (i as usize) < MAX_TENSORS {
            tensors.push(TensorEntry {
                name,
                dtype,
                shape,
                elements,
                byte_size,
            });
        } else {
            truncated = true;
        }
    }

    if tensor_count_u64 > scan_limit {
        truncated = true;
    }

    let tensor_count = usize::try_from(tensor_count_u64).unwrap_or(usize::MAX);

    Ok(TensorInspectResult {
        format: "gguf".to_string(),
        file_size,
        tensor_count,
        total_params,
        truncated,
        metadata,
        tensors,
    })
}

fn read_gguf_string<R: Read + Seek>(
    reader: &mut BufReader<R>,
    max_full_len: u64,
    file_size: u64,
) -> Result<String, String> {
    let len = read_u64_le(reader)?;
    if len > file_size {
        return Err(format!("GGUF string length {len} exceeds file size"));
    }
    if len <= max_full_len {
        let mut buf = vec![0u8; len as usize];
        reader
            .read_exact(&mut buf)
            .map_err(|e| format!("Failed to read GGUF string: {e}"))?;
        Ok(String::from_utf8_lossy(&buf).into_owned())
    } else {
        let preview_len = (MAX_GGUF_STR_PREVIEW as u64).min(len) as usize;
        let mut preview = vec![0u8; preview_len];
        reader
            .read_exact(&mut preview)
            .map_err(|e| format!("Failed to read GGUF string preview: {e}"))?;
        let skip = len.saturating_sub(preview_len as u64);
        skip_bytes_buffered(reader, skip)?;
        Ok(format!(
            "{}… ({len} bytes)",
            String::from_utf8_lossy(&preview)
        ))
    }
}

fn skip_gguf_string<R: Read + Seek>(
    reader: &mut BufReader<R>,
    file_size: u64,
) -> Result<(), String> {
    let len = read_u64_le(reader)?;
    if len > file_size {
        return Err(format!("GGUF string length {len} exceeds file size"));
    }
    skip_bytes_buffered(reader, len)
}

fn read_gguf_value<R: Read + Seek>(
    reader: &mut BufReader<R>,
    val_type: u32,
    collect: bool,
    file_size: u64,
    depth: u8,
) -> Result<String, String> {
    match val_type {
        0 => {
            let v = read_u8(reader)?;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        1 => {
            let v = read_u8(reader)? as i8;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        2 => {
            let v = read_u16_le(reader)?;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        3 => {
            let v = read_u16_le(reader)? as i16;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        4 => {
            let v = read_u32_le(reader)?;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        5 => {
            let v = read_u32_le(reader)? as i32;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        6 => {
            let v = f32::from_bits(read_u32_le(reader)?);
            Ok(if collect {
                format!("{v}")
            } else {
                String::new()
            })
        }
        7 => {
            let v = read_u8(reader)? != 0;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        8 => {
            if collect {
                read_gguf_string(reader, 2048, file_size)
            } else {
                skip_gguf_string(reader, file_size)?;
                Ok(String::new())
            }
        }
        9 => {
            if depth >= MAX_GGUF_ARRAY_DEPTH {
                return Err("GGUF nested array exceeds maximum depth".to_string());
            }
            let elem_type = read_u32_le(reader)?;
            let count = read_u64_le(reader)?;

            if let Some(elem_size) = gguf_scalar_byte_size(elem_type) {
                if collect && count <= 8 {
                    let mut items = Vec::with_capacity(count as usize);
                    for _ in 0..count {
                        items.push(read_gguf_value(
                            reader,
                            elem_type,
                            true,
                            file_size,
                            depth + 1,
                        )?);
                    }
                    Ok(format!("[{}]", items.join(", ")))
                } else {
                    let total_skip = count
                        .checked_mul(elem_size)
                        .ok_or_else(|| "GGUF array byte size overflow".to_string())?;
                    if total_skip > file_size {
                        return Err("GGUF array size exceeds file size".to_string());
                    }
                    skip_bytes_buffered(reader, total_skip)?;
                    Ok(if collect {
                        format!("[{}; {count}]", gguf_value_type_name(elem_type))
                    } else {
                        String::new()
                    })
                }
            } else if elem_type == 8 {
                // String array (e.g. tokenizer.ggml.tokens)
                if collect && count <= 8 {
                    let mut items = Vec::with_capacity(count as usize);
                    for _ in 0..count {
                        items.push(read_gguf_string(reader, 256, file_size)?);
                    }
                    Ok(format!("[{}]", items.join(", ")))
                } else {
                    for _ in 0..count {
                        skip_gguf_string(reader, file_size)?;
                    }
                    Ok(if collect {
                        format!("[STRING; {count}]")
                    } else {
                        String::new()
                    })
                }
            } else if elem_type == 9 {
                for _ in 0..count {
                    read_gguf_value(reader, 9, false, file_size, depth + 1)?;
                }
                Ok(if collect {
                    format!("[ARRAY; {count}]")
                } else {
                    String::new()
                })
            } else {
                Err(format!("Unknown GGUF array element type {elem_type}"))
            }
        }
        10 => {
            let v = read_u64_le(reader)?;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        11 => {
            let v = read_u64_le(reader)? as i64;
            Ok(if collect { v.to_string() } else { String::new() })
        }
        12 => {
            let v = f64::from_bits(read_u64_le(reader)?);
            Ok(if collect {
                format!("{v}")
            } else {
                String::new()
            })
        }
        other => Err(format!("Unknown GGUF metadata value type {other}")),
    }
}

fn gguf_scalar_byte_size(val_type: u32) -> Option<u64> {
    match val_type {
        0 | 1 | 7 => Some(1),
        2 | 3 => Some(2),
        4 | 5 | 6 => Some(4),
        10 | 11 | 12 => Some(8),
        _ => None,
    }
}

fn gguf_value_type_name(val_type: u32) -> &'static str {
    match val_type {
        0 => "UINT8",
        1 => "INT8",
        2 => "UINT16",
        3 => "INT16",
        4 => "UINT32",
        5 => "INT32",
        6 => "FLOAT32",
        7 => "BOOL",
        8 => "STRING",
        9 => "ARRAY",
        10 => "UINT64",
        11 => "INT64",
        12 => "FLOAT64",
        _ => "UNKNOWN",
    }
}

fn ggml_type_info(id: u32) -> (String, u64, u64) {
    let (name, block_size, type_bytes) = match id {
        0 => ("F32", 1, 4),
        1 => ("F16", 1, 2),
        2 => ("Q4_0", 32, 18),
        3 => ("Q4_1", 32, 20),
        6 => ("Q5_0", 32, 22),
        7 => ("Q5_1", 32, 24),
        8 => ("Q8_0", 32, 34),
        9 => ("Q8_1", 32, 36),
        10 => ("Q2_K", 256, 84),
        11 => ("Q3_K", 256, 110),
        12 => ("Q4_K", 256, 144),
        13 => ("Q5_K", 256, 176),
        14 => ("Q6_K", 256, 210),
        15 => ("Q8_K", 256, 292),
        16 => ("IQ2_XXS", 256, 66),
        17 => ("IQ2_XS", 256, 74),
        18 => ("IQ3_XXS", 256, 98),
        19 => ("IQ1_S", 256, 50),
        20 => ("IQ4_NL", 32, 18),
        21 => ("IQ3_S", 256, 110),
        22 => ("IQ2_S", 256, 82),
        23 => ("IQ4_XS", 256, 136),
        24 => ("I8", 1, 1),
        25 => ("I16", 1, 2),
        26 => ("I32", 1, 4),
        27 => ("I64", 1, 8),
        28 => ("F64", 1, 8),
        29 => ("IQ1_M", 256, 56),
        30 => ("BF16", 1, 2),
        34 => ("TQ1_0", 256, 54),
        35 => ("TQ2_0", 256, 66),
        39 => ("MXFP4", 32, 17),
        _ => return (format!("GGML_{id}"), 1, 0),
    };
    (name.to_string(), block_size, type_bytes)
}

// ============================================================================
// NumPy (.npy / .npz)
// ============================================================================

fn inspect_npy(
    file: &mut File,
    file_size: u64,
    name: String,
) -> Result<TensorInspectResult, String> {
    let (entry, metadata) = parse_npy_stream(file, name)?;
    let total_params = entry.elements;

    Ok(TensorInspectResult {
        format: "npy".to_string(),
        file_size,
        tensor_count: 1,
        total_params,
        truncated: false,
        metadata,
        tensors: vec![entry],
    })
}

fn inspect_npz(file: File, file_size: u64) -> Result<TensorInspectResult, String> {
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Failed to open NPZ archive: {e}"))?;

    let total_archive_entries = archive.len();
    let mut tensors = Vec::new();
    let mut total_params: u64 = 0;
    let mut npy_count: usize = 0;
    let mut truncated = false;

    for i in 0..total_archive_entries {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed to read NPZ entry {i}: {e}"))?;
        let raw_name = entry.name().to_string();
        if !raw_name.ends_with(".npy") {
            continue;
        }
        npy_count = npy_count.saturating_add(1);
        if tensors.len() >= MAX_NPZ_ENTRIES {
            truncated = true;
            continue;
        }
        let array_name = raw_name
            .strip_suffix(".npy")
            .unwrap_or(&raw_name)
            .to_string();
        if let Ok((tensor, _)) = parse_npy_stream(&mut entry, array_name) {
            total_params = total_params.saturating_add(tensor.elements);
            tensors.push(tensor);
        }
    }

    let metadata = vec![
        TensorMetaPair {
            key: "archive_entries".to_string(),
            value: total_archive_entries.to_string(),
        },
        TensorMetaPair {
            key: "arrays".to_string(),
            value: npy_count.to_string(),
        },
    ];

    Ok(TensorInspectResult {
        format: "npz".to_string(),
        file_size,
        tensor_count: npy_count,
        total_params,
        truncated,
        metadata,
        tensors,
    })
}

fn parse_npy_stream<R: Read>(
    reader: &mut R,
    name: String,
) -> Result<(TensorEntry, Vec<TensorMetaPair>), String> {
    let mut magic = [0u8; 6];
    reader
        .read_exact(&mut magic)
        .map_err(|e| format!("Failed to read NPY magic: {e}"))?;
    if &magic != b"\x93NUMPY" {
        return Err("Invalid NumPy (.npy) magic bytes".to_string());
    }

    let mut ver = [0u8; 2];
    reader
        .read_exact(&mut ver)
        .map_err(|e| format!("Failed to read NPY version: {e}"))?;
    let (major, minor) = (ver[0], ver[1]);

    let header_len: u64 = match major {
        1 => {
            let mut b = [0u8; 2];
            reader
                .read_exact(&mut b)
                .map_err(|e| format!("Failed to read NPY v1 header length: {e}"))?;
            u16::from_le_bytes(b) as u64
        }
        2 | 3 => {
            let mut b = [0u8; 4];
            reader
                .read_exact(&mut b)
                .map_err(|e| format!("Failed to read NPY v{major} header length: {e}"))?;
            u32::from_le_bytes(b) as u64
        }
        _ => return Err(format!("Unsupported NPY version {major}.{minor}")),
    };

    if header_len == 0 || header_len > MAX_NPY_HEADER_BYTES {
        return Err(format!(
            "NPY header length {header_len} exceeds safety limit"
        ));
    }

    let mut header_bytes = vec![0u8; header_len as usize];
    reader
        .read_exact(&mut header_bytes)
        .map_err(|e| format!("Failed to read NPY header: {e}"))?;
    let header_str = String::from_utf8_lossy(&header_bytes);

    let descr = extract_py_dict_string(&header_str, "descr")
        .ok_or_else(|| "Missing 'descr' in NPY header".to_string())?;
    let fortran_order = extract_py_dict_bool(&header_str, "fortran_order").unwrap_or(false);
    let shape = extract_py_dict_shape(&header_str, "shape")
        .ok_or_else(|| "Missing 'shape' in NPY header".to_string())?;

    let (dtype, item_size) = parse_numpy_descr(&descr);
    let elements = shape_elements(&shape);
    let byte_size = elements.saturating_mul(item_size);

    let metadata = vec![
        TensorMetaPair {
            key: "version".to_string(),
            value: format!("{major}.{minor}"),
        },
        TensorMetaPair {
            key: "descr".to_string(),
            value: descr,
        },
        TensorMetaPair {
            key: "fortran_order".to_string(),
            value: fortran_order.to_string(),
        },
    ];

    Ok((
        TensorEntry {
            name,
            dtype,
            shape,
            elements,
            byte_size,
        },
        metadata,
    ))
}

fn find_py_dict_value<'a>(dict: &'a str, key: &str) -> Option<&'a str> {
    let single = format!("'{key}'");
    let double = format!("\"{key}\"");
    let key_pos = dict.find(&single).or_else(|| dict.find(&double))?;
    let after_key = &dict[key_pos + key.len() + 2..];
    let colon_pos = after_key.find(':')?;
    Some(after_key[colon_pos + 1..].trim_start())
}

fn extract_py_dict_string(dict: &str, key: &str) -> Option<String> {
    let val = find_py_dict_value(dict, key)?;
    let quote = val.chars().next()?;
    if quote == '\'' || quote == '"' {
        let rest = &val[quote.len_utf8()..];
        let end = rest.find(quote)?;
        Some(rest[..end].to_string())
    } else if quote == '[' {
        // Structured dtype list, e.g. [('x', '<f4'), ('y', '<f4')]
        let mut depth = 0usize;
        for (idx, ch) in val.char_indices() {
            match ch {
                '[' => depth += 1,
                ']' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return Some(val[..=idx].to_string());
                    }
                }
                _ => {}
            }
        }
        None
    } else {
        None
    }
}

fn extract_py_dict_bool(dict: &str, key: &str) -> Option<bool> {
    let val = find_py_dict_value(dict, key)?;
    if val.starts_with("True") {
        Some(true)
    } else if val.starts_with("False") {
        Some(false)
    } else {
        None
    }
}

fn extract_py_dict_shape(dict: &str, key: &str) -> Option<Vec<u64>> {
    let val = find_py_dict_value(dict, key)?;
    if !val.starts_with('(') {
        return None;
    }
    let close = val.find(')')?;
    let inner = val[1..close].trim();
    if inner.is_empty() {
        return Some(Vec::new());
    }
    let mut dims = Vec::new();
    for part in inner.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let dim = trimmed.parse::<u64>().ok()?;
        dims.push(dim);
    }
    Some(dims)
}

fn parse_numpy_descr(descr: &str) -> (String, u64) {
    if descr.starts_with('[') {
        return ("structured".to_string(), 0);
    }
    let core = descr.trim_start_matches(['<', '>', '=', '|']);
    let mut chars = core.chars();
    let Some(kind) = chars.next() else {
        return (descr.to_string(), 0);
    };
    let size: u64 = chars.as_str().parse().unwrap_or(0);
    let label = match (kind, size) {
        ('b', 1) => "bool".to_string(),
        ('i', 1) => "int8".to_string(),
        ('i', 2) => "int16".to_string(),
        ('i', 4) => "int32".to_string(),
        ('i', 8) => "int64".to_string(),
        ('u', 1) => "uint8".to_string(),
        ('u', 2) => "uint16".to_string(),
        ('u', 4) => "uint32".to_string(),
        ('u', 8) => "uint64".to_string(),
        ('f', 2) => "float16".to_string(),
        ('f', 4) => "float32".to_string(),
        ('f', 8) => "float64".to_string(),
        ('f', 16) => "float128".to_string(),
        ('c', 8) => "complex64".to_string(),
        ('c', 16) => "complex128".to_string(),
        ('S', n) => return (format!("bytes{n}"), n),
        ('U', n) => return (format!("str{n}"), n.saturating_mul(4)),
        ('V', n) => return (format!("void{n}"), n),
        _ => descr.to_string(),
    };
    (label, size)
}

// ============================================================================
// Apache Parquet (Thrift Compact Protocol FileMetaData)
// ============================================================================

struct ParquetSchemaElement {
    name: String,
    physical_type: Option<i32>,
    num_children: Option<i32>,
    converted_type: Option<i32>,
    logical_type: Option<String>,
}

struct ParquetFileMeta {
    version: i32,
    num_rows: u64,
    schema: Vec<ParquetSchemaElement>,
    row_group_count: usize,
    created_by: Option<String>,
    key_value_metadata: Vec<TensorMetaPair>,
    column_byte_sizes: BTreeMap<String, u64>,
    codecs: BTreeMap<String, usize>,
}

fn inspect_parquet(file: &mut File, file_size: u64) -> Result<TensorInspectResult, String> {
    if file_size < 12 {
        return Err("File is too small to be a valid Parquet file".to_string());
    }

    let mut start_magic = [0u8; 4];
    file.read_exact(&mut start_magic)
        .map_err(|e| format!("Failed to read Parquet header magic: {e}"))?;
    if &start_magic != b"PAR1" {
        return Err("Invalid Parquet header magic (expected PAR1)".to_string());
    }

    file.seek(SeekFrom::End(-8))
        .map_err(|e| format!("Failed to seek to Parquet footer: {e}"))?;
    let mut trailer = [0u8; 8];
    file.read_exact(&mut trailer)
        .map_err(|e| format!("Failed to read Parquet trailer: {e}"))?;
    if &trailer[4..8] != b"PAR1" {
        return Err("Invalid Parquet trailing magic (expected PAR1)".to_string());
    }

    let footer_len = u32::from_le_bytes([trailer[0], trailer[1], trailer[2], trailer[3]]) as u64;
    if footer_len == 0 || footer_len > MAX_HEADER_BYTES {
        return Err(format!(
            "Parquet footer length {footer_len} exceeds safety limit"
        ));
    }
    if footer_len.saturating_add(12) > file_size {
        return Err(format!(
            "Parquet footer length {footer_len} exceeds file size {file_size}"
        ));
    }

    let footer_offset = file_size - 8 - footer_len;
    file.seek(SeekFrom::Start(footer_offset))
        .map_err(|e| format!("Failed to seek to Parquet FileMetaData: {e}"))?;
    let mut footer_bytes = vec![0u8; footer_len as usize];
    file.read_exact(&mut footer_bytes)
        .map_err(|e| format!("Failed to read Parquet FileMetaData: {e}"))?;

    let mut reader = ThriftCompactReader::new(&footer_bytes);
    let meta = parse_parquet_file_metadata(&mut reader)?;

    // Build leaf columns with dotted paths from the Parquet schema tree.
    let mut tensors = Vec::new();
    let mut total_columns: usize = 0;
    let mut truncated = false;

    // Stack of (group_name, remaining_children). Root element is skipped from path prefix.
    let mut path_stack: Vec<(Option<String>, i32)> = Vec::new();

    for (idx, elem) in meta.schema.iter().enumerate() {
        let is_root = idx == 0 && elem.physical_type.is_none() && elem.num_children.is_some();

        // Decrement parent's remaining child count before pushing.
        if !is_root {
            if let Some(top) = path_stack.last_mut() {
                top.1 = top.1.saturating_sub(1);
            }
        }

        let current_path = if is_root {
            String::new()
        } else {
            let mut parts: Vec<&str> = path_stack
                .iter()
                .filter_map(|(n, _)| n.as_deref())
                .collect();
            parts.push(&elem.name);
            parts.join(".")
        };

        if let Some(children) = elem.num_children {
            if children > 0 {
                let prefix = if is_root { None } else { Some(elem.name.clone()) };
                path_stack.push((prefix, children));
            }
        } else if elem.physical_type.is_some() {
            total_columns = total_columns.saturating_add(1);
            if tensors.len() < MAX_TENSORS {
                let phys = parquet_physical_type_name(elem.physical_type.unwrap_or(-1));
                let dtype = if let Some(ref logical) = elem.logical_type {
                    format!("{phys} ({logical})")
                } else if let Some(conv) = elem.converted_type {
                    format!("{phys} ({})", parquet_converted_type_name(conv))
                } else {
                    phys.to_string()
                };

                let byte_size = meta
                    .column_byte_sizes
                    .get(&current_path)
                    .copied()
                    .unwrap_or(0);

                tensors.push(TensorEntry {
                    name: current_path,
                    dtype,
                    shape: vec![meta.num_rows],
                    elements: meta.num_rows,
                    byte_size,
                });
            } else {
                truncated = true;
            }
        }

        while path_stack.last().is_some_and(|(_, rem)| *rem <= 0) {
            path_stack.pop();
        }
    }

    let mut metadata = vec![
        TensorMetaPair {
            key: "format_version".to_string(),
            value: meta.version.to_string(),
        },
        TensorMetaPair {
            key: "num_rows".to_string(),
            value: meta.num_rows.to_string(),
        },
        TensorMetaPair {
            key: "row_groups".to_string(),
            value: meta.row_group_count.to_string(),
        },
        TensorMetaPair {
            key: "columns".to_string(),
            value: total_columns.to_string(),
        },
    ];

    if let Some(created_by) = meta.created_by {
        metadata.push(TensorMetaPair {
            key: "created_by".to_string(),
            value: truncate_string(&created_by, 256),
        });
    }
    if !meta.codecs.is_empty() {
        let codec_summary = meta
            .codecs
            .keys()
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        metadata.push(TensorMetaPair {
            key: "compression".to_string(),
            value: codec_summary,
        });
    }
    for kv in meta.key_value_metadata {
        if metadata.len() >= MAX_METADATA_ENTRIES {
            break;
        }
        metadata.push(kv);
    }

    let total_params = meta.num_rows.saturating_mul(total_columns as u64);

    Ok(TensorInspectResult {
        format: "parquet".to_string(),
        file_size,
        tensor_count: total_columns,
        total_params,
        truncated,
        metadata,
        tensors,
    })
}

struct ThriftCompactReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> ThriftCompactReader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn read_u8(&mut self) -> Result<u8, String> {
        if self.pos >= self.buf.len() {
            return Err("Unexpected EOF in Thrift Compact payload".to_string());
        }
        let b = self.buf[self.pos];
        self.pos += 1;
        Ok(b)
    }

    fn read_bytes(&mut self, len: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(len)
            .ok_or_else(|| "Thrift length overflow".to_string())?;
        if end > self.buf.len() {
            return Err("Unexpected EOF while reading Thrift bytes".to_string());
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_varint_u64(&mut self) -> Result<u64, String> {
        let mut result: u64 = 0;
        let mut shift: u32 = 0;
        for _ in 0..10 {
            let b = self.read_u8()?;
            result |= ((b & 0x7F) as u64)
                .checked_shl(shift)
                .ok_or_else(|| "Thrift varint shift overflow".to_string())?;
            if (b & 0x80) == 0 {
                return Ok(result);
            }
            shift += 7;
        }
        Err("Thrift varint exceeded 10 bytes".to_string())
    }

    fn read_varint_u32(&mut self) -> Result<u32, String> {
        let v = self.read_varint_u64()?;
        u32::try_from(v).map_err(|_| "Thrift u32 varint overflow".to_string())
    }

    fn read_zigzag_i64(&mut self) -> Result<i64, String> {
        let n = self.read_varint_u64()?;
        Ok(((n >> 1) as i64) ^ (-((n & 1) as i64)))
    }

    fn read_zigzag_i32(&mut self) -> Result<i32, String> {
        let v = self.read_zigzag_i64()?;
        i32::try_from(v).map_err(|_| "Thrift i32 zigzag overflow".to_string())
    }

    fn read_zigzag_i16(&mut self) -> Result<i16, String> {
        let v = self.read_zigzag_i64()?;
        i16::try_from(v).map_err(|_| "Thrift i16 zigzag overflow".to_string())
    }

    fn read_string(&mut self) -> Result<String, String> {
        let len = self.read_varint_u32()? as usize;
        let bytes = self.read_bytes(len)?;
        Ok(String::from_utf8_lossy(bytes).into_owned())
    }

    fn read_field_header(&mut self, last_field_id: &mut i16) -> Result<Option<(i16, u8)>, String> {
        let header = self.read_u8()?;
        if header == 0 {
            return Ok(None);
        }
        let delta = ((header >> 4) & 0x0F) as i16;
        let field_type = header & 0x0F;
        let field_id = if delta == 0 {
            self.read_zigzag_i16()?
        } else {
            last_field_id
                .checked_add(delta)
                .ok_or_else(|| "Thrift field id overflow".to_string())?
        };
        *last_field_id = field_id;
        Ok(Some((field_id, field_type)))
    }

    fn read_list_header(&mut self) -> Result<(u8, u32), String> {
        let b = self.read_u8()?;
        let elem_type = b & 0x0F;
        let size_nibble = (b >> 4) & 0x0F;
        let size = if size_nibble == 15 {
            self.read_varint_u32()?
        } else {
            size_nibble as u32
        };
        Ok((elem_type, size))
    }

    fn skip_field(&mut self, field_type: u8, depth: u8) -> Result<(), String> {
        if depth >= MAX_THRIFT_DEPTH {
            return Err("Thrift nesting depth limit exceeded".to_string());
        }
        match field_type {
            1 | 2 => Ok(()), // inline struct bool true/false (0 bytes)
            3 => {
                self.read_u8()?;
                Ok(())
            }
            4 | 5 | 6 => {
                self.read_varint_u64()?;
                Ok(())
            }
            7 => {
                self.read_bytes(8)?;
                Ok(())
            }
            8 => {
                let len = self.read_varint_u32()? as usize;
                self.read_bytes(len)?;
                Ok(())
            }
            9 | 10 => {
                let (elem_type, size) = self.read_list_header()?;
                for _ in 0..size {
                    self.skip_collection_elem(elem_type, depth + 1)?;
                }
                Ok(())
            }
            11 => {
                let size = self.read_varint_u32()?;
                if size > 0 {
                    let kv = self.read_u8()?;
                    let key_type = (kv >> 4) & 0x0F;
                    let val_type = kv & 0x0F;
                    for _ in 0..size {
                        self.skip_collection_elem(key_type, depth + 1)?;
                        self.skip_collection_elem(val_type, depth + 1)?;
                    }
                }
                Ok(())
            }
            12 => {
                let mut last_id = 0i16;
                while let Some((_, ft)) = self.read_field_header(&mut last_id)? {
                    self.skip_field(ft, depth + 1)?;
                }
                Ok(())
            }
            13 => {
                self.read_bytes(16)?;
                Ok(())
            }
            other => Err(format!("Unknown Thrift Compact type id {other}")),
        }
    }

    fn skip_collection_elem(&mut self, elem_type: u8, depth: u8) -> Result<(), String> {
        match elem_type {
            1 | 2 => {
                // Inside collections, booleans occupy 1 byte each.
                self.read_u8()?;
                Ok(())
            }
            other => self.skip_field(other, depth),
        }
    }
}

fn parse_parquet_file_metadata(reader: &mut ThriftCompactReader<'_>) -> Result<ParquetFileMeta, String> {
    let mut version: i32 = 0;
    let mut num_rows: u64 = 0;
    let mut schema = Vec::new();
    let mut row_group_count: usize = 0;
    let mut created_by: Option<String> = None;
    let mut key_value_metadata = Vec::new();
    let mut column_byte_sizes: BTreeMap<String, u64> = BTreeMap::new();
    let mut codecs: BTreeMap<String, usize> = BTreeMap::new();

    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        match (field_id, field_type) {
            (1, 5) => {
                version = reader.read_zigzag_i32()?;
            }
            (2, 9) => {
                let (elem_type, size) = reader.read_list_header()?;
                if elem_type != 12 {
                    return Err("Expected struct elements in Parquet schema list".to_string());
                }
                for _ in 0..size {
                    schema.push(parse_parquet_schema_element(reader)?);
                }
            }
            (3, 6) => {
                let rows = reader.read_zigzag_i64()?;
                num_rows = u64::try_from(rows).unwrap_or(0);
            }
            (4, 9) => {
                let (elem_type, size) = reader.read_list_header()?;
                row_group_count = size as usize;
                if elem_type == 12 {
                    for _ in 0..size {
                        parse_parquet_row_group(reader, &mut column_byte_sizes, &mut codecs)?;
                    }
                } else {
                    for _ in 0..size {
                        reader.skip_collection_elem(elem_type, 1)?;
                    }
                }
            }
            (5, 9) => {
                let (elem_type, size) = reader.read_list_header()?;
                if elem_type == 12 {
                    for _ in 0..size {
                        let kv = parse_parquet_key_value(reader)?;
                        if key_value_metadata.len() < MAX_METADATA_ENTRIES {
                            key_value_metadata.push(kv);
                        }
                    }
                } else {
                    for _ in 0..size {
                        reader.skip_collection_elem(elem_type, 1)?;
                    }
                }
            }
            (6, 8) => {
                created_by = Some(reader.read_string()?);
            }
            _ => {
                reader.skip_field(field_type, 1)?;
            }
        }
    }

    Ok(ParquetFileMeta {
        version,
        num_rows,
        schema,
        row_group_count,
        created_by,
        key_value_metadata,
        column_byte_sizes,
        codecs,
    })
}

fn parse_parquet_schema_element(
    reader: &mut ThriftCompactReader<'_>,
) -> Result<ParquetSchemaElement, String> {
    let mut name = String::new();
    let mut physical_type = None;
    let mut num_children = None;
    let mut converted_type = None;
    let mut logical_type = None;

    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        match (field_id, field_type) {
            (1, 5) => physical_type = Some(reader.read_zigzag_i32()?),
            (4, 8) => name = reader.read_string()?,
            (5, 5) => num_children = Some(reader.read_zigzag_i32()?),
            (6, 5) => converted_type = Some(reader.read_zigzag_i32()?),
            (10, 12) => logical_type = parse_parquet_logical_type(reader)?,
            _ => reader.skip_field(field_type, 2)?,
        }
    }

    Ok(ParquetSchemaElement {
        name,
        physical_type,
        num_children,
        converted_type,
        logical_type,
    })
}

fn parse_parquet_logical_type(
    reader: &mut ThriftCompactReader<'_>,
) -> Result<Option<String>, String> {
    let mut label = None;
    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        label = Some(
            match field_id {
                1 => "STRING",
                2 => "MAP",
                3 => "LIST",
                4 => "ENUM",
                5 => "DECIMAL",
                6 => "DATE",
                7 => "TIME",
                8 => "TIMESTAMP",
                10 => "INTEGER",
                11 => "NULL",
                12 => "JSON",
                13 => "BSON",
                14 => "UUID",
                15 => "FLOAT16",
                16 => "VARIANT",
                17 => "GEOMETRY",
                18 => "GEOGRAPHY",
                _ => "LOGICAL",
            }
            .to_string(),
        );
        reader.skip_field(field_type, 3)?;
    }
    Ok(label)
}

fn parse_parquet_key_value(reader: &mut ThriftCompactReader<'_>) -> Result<TensorMetaPair, String> {
    let mut key = String::new();
    let mut value = String::new();
    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        match (field_id, field_type) {
            (1, 8) => key = reader.read_string()?,
            (2, 8) => value = truncate_string(&reader.read_string()?, 512),
            _ => reader.skip_field(field_type, 2)?,
        }
    }
    Ok(TensorMetaPair { key, value })
}

fn parse_parquet_row_group(
    reader: &mut ThriftCompactReader<'_>,
    column_byte_sizes: &mut BTreeMap<String, u64>,
    codecs: &mut BTreeMap<String, usize>,
) -> Result<(), String> {
    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        match (field_id, field_type) {
            (1, 9) => {
                let (elem_type, size) = reader.read_list_header()?;
                if elem_type == 12 {
                    for _ in 0..size {
                        parse_parquet_column_chunk(reader, column_byte_sizes, codecs)?;
                    }
                } else {
                    for _ in 0..size {
                        reader.skip_collection_elem(elem_type, 2)?;
                    }
                }
            }
            _ => reader.skip_field(field_type, 2)?,
        }
    }
    Ok(())
}

fn parse_parquet_column_chunk(
    reader: &mut ThriftCompactReader<'_>,
    column_byte_sizes: &mut BTreeMap<String, u64>,
    codecs: &mut BTreeMap<String, usize>,
) -> Result<(), String> {
    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        match (field_id, field_type) {
            (3, 12) => parse_parquet_column_metadata(reader, column_byte_sizes, codecs)?,
            _ => reader.skip_field(field_type, 3)?,
        }
    }
    Ok(())
}

fn parse_parquet_column_metadata(
    reader: &mut ThriftCompactReader<'_>,
    column_byte_sizes: &mut BTreeMap<String, u64>,
    codecs: &mut BTreeMap<String, usize>,
) -> Result<(), String> {
    let mut path_parts = Vec::new();
    let mut uncompressed_size: u64 = 0;
    let mut compressed_size: u64 = 0;

    let mut last_id = 0i16;
    while let Some((field_id, field_type)) = reader.read_field_header(&mut last_id)? {
        match (field_id, field_type) {
            (3, 9) => {
                let (elem_type, size) = reader.read_list_header()?;
                if elem_type == 8 {
                    for _ in 0..size {
                        path_parts.push(reader.read_string()?);
                    }
                } else {
                    for _ in 0..size {
                        reader.skip_collection_elem(elem_type, 4)?;
                    }
                }
            }
            (4, 5) => {
                let codec_id = reader.read_zigzag_i32()?;
                *codecs
                    .entry(parquet_codec_name(codec_id).to_string())
                    .or_insert(0) += 1;
            }
            (6, 6) => {
                let sz = reader.read_zigzag_i64()?;
                uncompressed_size = u64::try_from(sz).unwrap_or(0);
            }
            (7, 6) => {
                let sz = reader.read_zigzag_i64()?;
                compressed_size = u64::try_from(sz).unwrap_or(0);
            }
            _ => reader.skip_field(field_type, 4)?,
        }
    }

    if !path_parts.is_empty() {
        let key = path_parts.join(".");
        let size = if uncompressed_size > 0 {
            uncompressed_size
        } else {
            compressed_size
        };
        let entry = column_byte_sizes.entry(key).or_insert(0);
        *entry = entry.saturating_add(size);
    }

    Ok(())
}

fn parquet_physical_type_name(id: i32) -> &'static str {
    match id {
        0 => "BOOLEAN",
        1 => "INT32",
        2 => "INT64",
        3 => "INT96",
        4 => "FLOAT",
        5 => "DOUBLE",
        6 => "BYTE_ARRAY",
        7 => "FIXED_LEN_BYTE_ARRAY",
        _ => "UNKNOWN",
    }
}

fn parquet_converted_type_name(id: i32) -> &'static str {
    match id {
        0 => "UTF8",
        1 => "MAP",
        2 => "MAP_KEY_VALUE",
        3 => "LIST",
        4 => "ENUM",
        5 => "DECIMAL",
        6 => "DATE",
        7 => "TIME_MILLIS",
        8 => "TIME_MICROS",
        9 => "TIMESTAMP_MILLIS",
        10 => "TIMESTAMP_MICROS",
        11 => "UINT_8",
        12 => "UINT_16",
        13 => "UINT_32",
        14 => "UINT_64",
        15 => "INT_8",
        16 => "INT_16",
        17 => "INT_32",
        18 => "INT_64",
        19 => "JSON",
        20 => "BSON",
        21 => "INTERVAL",
        _ => "CONVERTED",
    }
}

fn parquet_codec_name(id: i32) -> &'static str {
    match id {
        0 => "UNCOMPRESSED",
        1 => "SNAPPY",
        2 => "GZIP",
        3 => "LZO",
        4 => "BROTLI",
        5 => "LZ4",
        6 => "ZSTD",
        7 => "LZ4_RAW",
        _ => "UNKNOWN",
    }
}

// ============================================================================
// Shared Low-Level Helpers
// ============================================================================

fn shape_elements(shape: &[u64]) -> u64 {
    shape
        .iter()
        .copied()
        .fold(1u64, |acc, d| acc.saturating_mul(d))
}

fn truncate_string(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

fn skip_bytes_buffered<R: Read + Seek>(
    reader: &mut BufReader<R>,
    mut count: u64,
) -> Result<(), String> {
    while count > 0 {
        let step = count.min(i64::MAX as u64) as i64;
        reader
            .seek_relative(step)
            .map_err(|e| format!("Failed to seek forward {step} bytes: {e}"))?;
        count -= step as u64;
    }
    Ok(())
}

fn read_u8<R: Read>(reader: &mut R) -> Result<u8, String> {
    let mut buf = [0u8; 1];
    reader
        .read_exact(&mut buf)
        .map_err(|e| format!("Unexpected EOF reading u8: {e}"))?;
    Ok(buf[0])
}

fn read_u16_le<R: Read>(reader: &mut R) -> Result<u16, String> {
    let mut buf = [0u8; 2];
    reader
        .read_exact(&mut buf)
        .map_err(|e| format!("Unexpected EOF reading u16: {e}"))?;
    Ok(u16::from_le_bytes(buf))
}

fn read_u32_le<R: Read>(reader: &mut R) -> Result<u32, String> {
    let mut buf = [0u8; 4];
    reader
        .read_exact(&mut buf)
        .map_err(|e| format!("Unexpected EOF reading u32: {e}"))?;
    Ok(u32::from_le_bytes(buf))
}

fn read_u64_le<R: Read>(reader: &mut R) -> Result<u64, String> {
    let mut buf = [0u8; 8];
    reader
        .read_exact(&mut buf)
        .map_err(|e| format!("Unexpected EOF reading u64: {e}"))?;
    Ok(u64::from_le_bytes(buf))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    fn temp_path(name: &str) -> PathBuf {
        let mut p = std::env::temp_dir();
        p.push(format!("codecity_inspect_ml_test_{name}"));
        p
    }

    #[test]
    fn test_safetensors_parse() {
        let path = temp_path("sample.safetensors");
        let header = serde_json::json!({
            "__metadata__": { "format": "pt" },
            "layer.weight": {
                "dtype": "F16",
                "shape": [4, 8],
                "data_offsets": [0, 64]
            },
            "layer.bias": {
                "dtype": "F32",
                "shape": [4],
                "data_offsets": [64, 80]
            }
        })
        .to_string();
        let mut data = Vec::new();
        data.extend_from_slice(&(header.len() as u64).to_le_bytes());
        data.extend_from_slice(header.as_bytes());
        data.extend_from_slice(&vec![0u8; 80]);
        std::fs::write(&path, &data).unwrap();

        let res = inspect_tensor_file(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(res.format, "safetensors");
        assert_eq!(res.tensor_count, 2);
        assert_eq!(res.total_params, 36);
        assert!(!res.truncated);
        assert!(res
            .metadata
            .iter()
            .any(|m| m.key == "format" && m.value == "pt"));
        assert!(res
            .tensors
            .iter()
            .any(|t| t.name == "layer.weight" && t.dtype == "F16" && t.byte_size == 64));
    }

    #[test]
    fn test_gguf_parse() {
        let path = temp_path("sample.gguf");
        let mut buf = Vec::new();
        buf.extend_from_slice(b"GGUF");
        buf.extend_from_slice(&3u32.to_le_bytes()); // version 3
        buf.extend_from_slice(&1u64.to_le_bytes()); // 1 tensor
        buf.extend_from_slice(&2u64.to_le_bytes()); // 2 metadata KVs

        // KV 1: general.architecture = "llama"
        let k1 = b"general.architecture";
        buf.extend_from_slice(&(k1.len() as u64).to_le_bytes());
        buf.extend_from_slice(k1);
        buf.extend_from_slice(&8u32.to_le_bytes()); // STRING
        let v1 = b"llama";
        buf.extend_from_slice(&(v1.len() as u64).to_le_bytes());
        buf.extend_from_slice(v1);

        // KV 2: big uint32 array (10 elements)
        let k2 = b"test.arr";
        buf.extend_from_slice(&(k2.len() as u64).to_le_bytes());
        buf.extend_from_slice(k2);
        buf.extend_from_slice(&9u32.to_le_bytes()); // ARRAY
        buf.extend_from_slice(&4u32.to_le_bytes()); // UINT32
        buf.extend_from_slice(&10u64.to_le_bytes());
        for i in 0..10u32 {
            buf.extend_from_slice(&i.to_le_bytes());
        }

        // Tensor 1: tok_embd.weight [256, 4] Q4_K
        let tname = b"tok_embd.weight";
        buf.extend_from_slice(&(tname.len() as u64).to_le_bytes());
        buf.extend_from_slice(tname);
        buf.extend_from_slice(&2u32.to_le_bytes()); // n_dims
        buf.extend_from_slice(&256u64.to_le_bytes());
        buf.extend_from_slice(&4u64.to_le_bytes());
        buf.extend_from_slice(&12u32.to_le_bytes()); // Q4_K
        buf.extend_from_slice(&0u64.to_le_bytes()); // offset

        std::fs::write(&path, &buf).unwrap();
        let res = inspect_tensor_file(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(res.format, "gguf");
        assert_eq!(res.tensor_count, 1);
        assert_eq!(res.total_params, 1024);
        assert_eq!(res.tensors[0].dtype, "Q4_K");
        assert_eq!(res.tensors[0].byte_size, 4 * 144);
        assert!(res
            .metadata
            .iter()
            .any(|m| m.key == "general.architecture" && m.value == "llama"));
        assert!(res
            .metadata
            .iter()
            .any(|m| m.key == "test.arr" && m.value == "[UINT32; 10]"));
    }

    #[test]
    fn test_npy_and_npz_parse() {
        let mut npy = Vec::new();
        npy.extend_from_slice(b"\x93NUMPY");
        npy.push(1);
        npy.push(0);
        let hdr = "{'descr': '<f4', 'fortran_order': False, 'shape': (3, 5), }\n";
        npy.extend_from_slice(&(hdr.len() as u16).to_le_bytes());
        npy.extend_from_slice(hdr.as_bytes());
        npy.extend_from_slice(&vec![0u8; 60]);

        let npy_path = temp_path("sample.npy");
        std::fs::write(&npy_path, &npy).unwrap();
        let res = inspect_tensor_file(&npy_path).unwrap();
        let _ = std::fs::remove_file(&npy_path);
        assert_eq!(res.format, "npy");
        assert_eq!(res.tensors[0].dtype, "float32");
        assert_eq!(res.tensors[0].shape, vec![3, 5]);
        assert_eq!(res.tensors[0].elements, 15);
        assert_eq!(res.tensors[0].byte_size, 60);

        let npz_path = temp_path("sample.npz");
        {
            let f = File::create(&npz_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("weights.npy", opts).unwrap();
            zw.write_all(&npy).unwrap();
            zw.finish().unwrap();
        }
        let npz_res = inspect_tensor_file(&npz_path).unwrap();
        let _ = std::fs::remove_file(&npz_path);
        assert_eq!(npz_res.format, "npz");
        assert_eq!(npz_res.tensor_count, 1);
        assert_eq!(npz_res.tensors[0].name, "weights");
        assert_eq!(npz_res.total_params, 15);
    }

    #[test]
    fn test_parquet_thrift_parse() {
        // Construct a minimal valid Parquet FileMetaData in Thrift Compact Protocol:
        // field 1 (i32): version = 2 -> delta 1, type 5 -> 0x15, zigzag(2)=4
        // field 2 (list<struct>): schema (2 elements: root + leaf 'id' INT64)
        // field 3 (i64): num_rows = 42 -> delta 1, type 6 -> 0x16, zigzag(42)=84
        // field 4 (list<struct>): row_groups (0 elements) -> delta 1, type 9 -> 0x19, size=0/type=12 -> 0x0C
        // STOP -> 0x00
        let mut footer = Vec::new();
        footer.push(0x15); // field 1, i32
        footer.push(4); // zigzag(2)

        footer.push(0x19); // field 2, list
        footer.push((2 << 4) | 12); // size=2, struct
        // SchemaElement 0 (root): name="schema", num_children=1
        footer.push(0x48); // field 4 (delta 4), string
        footer.push(6);
        footer.extend_from_slice(b"schema");
        footer.push(0x15); // field 5 (delta 1), i32
        footer.push(2); // zigzag(1)
        footer.push(0x00); // stop root
        // SchemaElement 1 (leaf): type=INT64(2), name="id"
        footer.push(0x15); // field 1, i32
        footer.push(4); // zigzag(2) = INT64
        footer.push(0x38); // field 4 (delta 3), string
        footer.push(2);
        footer.extend_from_slice(b"id");
        footer.push(0x00); // stop leaf

        footer.push(0x16); // field 3, i64
        footer.push(84); // zigzag(42)

        footer.push(0x19); // field 4, list
        footer.push(0x0C); // size=0, struct

        footer.push(0x00); // stop FileMetaData

        let mut pq = Vec::new();
        pq.extend_from_slice(b"PAR1");
        pq.extend_from_slice(&footer);
        pq.extend_from_slice(&(footer.len() as u32).to_le_bytes());
        pq.extend_from_slice(b"PAR1");

        let pq_path = temp_path("sample.parquet");
        std::fs::write(&pq_path, &pq).unwrap();
        let res = inspect_tensor_file(&pq_path).unwrap();
        let _ = std::fs::remove_file(&pq_path);

        assert_eq!(res.format, "parquet");
        assert_eq!(res.tensor_count, 1);
        assert_eq!(res.tensors[0].name, "id");
        assert_eq!(res.tensors[0].dtype, "INT64");
        assert_eq!(res.tensors[0].shape, vec![42]);
        assert_eq!(res.total_params, 42);
    }

    #[test]
    fn test_hex_inspect_and_magic() {
        let path = temp_path("sample.png");
        let mut data = b"\x89PNG\r\n\x1a\n".to_vec();
        data.extend_from_slice(&[0xAB; 500]);
        std::fs::write(&path, &data).unwrap();

        let res = inspect_hex_file(&path, 4, 100).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(res.magic_label.as_deref(), Some("PNG"));
        assert_eq!(res.offset, 4);
        assert_eq!(res.bytes.len(), 256); // clamped up from 100 to 256
        assert_eq!(res.file_size, 508);
    }
}
