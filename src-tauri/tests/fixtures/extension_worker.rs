use std::io::{self, Read, Write};

fn send(
    output: &mut impl Write,
    kind: &str,
    id: Option<u64>,
    data: &str,
    payload: &[u8],
) -> io::Result<()> {
    let id = id.map_or(String::new(), |id| format!(",\"id\":{id}"));
    let header = format!(
        r#"{{"type":"{kind}"{id},"data":{data},"payloadLength":{}}}"#,
        payload.len()
    );
    output.write_all(&(header.len() as u32).to_le_bytes())?;
    output.write_all(header.as_bytes())?;
    output.write_all(payload)?;
    output.flush()
}

fn number(header: &str, name: &str) -> Option<u64> {
    header
        .split_once(&format!("\"{name}\":"))?
        .1
        .split(|ch: char| !ch.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

fn main() -> io::Result<()> {
    let (mut input, mut output) = (io::stdin().lock(), io::stdout().lock());
    let mut file = b"sample".to_vec();
    let mut revision = 1;
    let mut writing = Vec::new();
    let mut read_offset = 0;
    loop {
        let mut size = [0; 4];
        if input.read_exact(&mut size).is_err() {
            return Ok(());
        }
        let mut header = vec![0; u32::from_le_bytes(size) as usize];
        input.read_exact(&mut header)?;
        let header = String::from_utf8(header).unwrap();
        let mut payload = vec![0; number(&header, "payloadLength").unwrap() as usize];
        input.read_exact(&mut payload)?;
        let id = number(&header, "id");
        if header.contains(r#""type":"hello""#) {
            send(
                &mut output,
                "hello",
                None,
                r#"{"pluginId":"example","protocolVersion":1}"#,
                &[],
            )?;
            continue;
        }
        if header.contains(r#""type":"shutdown""#) {
            return Ok(());
        }
        if header.contains(r#""type":"cancel""#) {
            send(
                &mut output,
                "error",
                id,
                r#"{"code":"cancelled","message":"Canceled."}"#,
                &[],
            )?;
            continue;
        }
        let method = header
            .split_once(r#""method":""#)
            .unwrap()
            .1
            .split('"')
            .next()
            .unwrap();
        let node = format!(
            r#"{{"reference":"ref/opaque","name":"sample.txt","kind":"file","capabilities":["read","write"],"mimeType":"text/x-dirlume-fixture","size":{},"revision":"{revision}"}}"#,
            file.len()
        );
        let data = match method {
            "openSource" => r#"{"session":"independent-source","root":{"reference":"root","name":"Test fixture","kind":"folder","capabilities":[]}}"#.into(),
            "list" if header.contains(r#""cursor":null"#) => format!(r#"{{"nodes":[{node}],"cursor":"next"}}"#),
            "list" => r#"{"nodes":[],"cursor":null}"#.into(),
            "stat" => node,
            "view" => r#"{"title":"Fixture record","fields":[{"label":"Subject","value":"Signed fixture"}],"text":"**From the worker**","markdown":true,"links":[{"label":"Sample attachment","reference":"ref/opaque"}]}"#.into(),
            "openRead" => { read_offset = 0; format!(r#"{{"stream":"reading","revision":"{revision}"}}"#) }
            "readChunk" => {
                let end = (read_offset + 3).min(file.len());
                send(&mut output, "result", id, if end == file.len() { r#"{"eof":true}"# } else { r#"{"eof":false}"# }, &file[read_offset..end])?;
                read_offset = end;
                continue;
            }
            "openWrite" if !header.contains(&format!(r#""revision":"{revision}""#)) => {
                send(&mut output, "error", id, r#"{"code":"conflict","message":"The file changed."}"#, &[])?;
                continue;
            }
            "openWrite" => { writing.clear(); r#"{"stream":"writing"}"#.into() }
            "writeChunk" => { writing.extend(payload); "null".into() }
            "commitWrite" => { file = std::mem::take(&mut writing); revision += 1; format!(r#"{{"revision":"{revision}"}}"#) }
            "wait" => continue,
            "crash" => std::process::exit(2),
            _ => "null".into(),
        };
        send(&mut output, "result", id, &data, &[])?;
    }
}
