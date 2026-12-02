use std::io;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const HEADER_LIMIT: usize = 64 * 1024;
pub(super) const PAYLOAD_LIMIT: usize = 256 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Header {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub data: Value,
    payload_length: usize,
}

#[derive(Debug)]
pub(super) struct Frame {
    pub header: Header,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn new(kind: &str, id: Option<u64>, data: Value, payload: Vec<u8>) -> Self {
        Self {
            header: Header {
                kind: kind.into(),
                id,
                data,
                payload_length: payload.len(),
            },
            payload,
        }
    }
}

fn invalid(detail: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, detail)
}

pub(super) async fn read(reader: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Frame>> {
    let mut prefix = [0; 4];
    if reader.read(&mut prefix[..1]).await? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut prefix[1..]).await?;
    let length = u32::from_le_bytes(prefix) as usize;
    if !(1..=HEADER_LIMIT).contains(&length) {
        return Err(invalid(
            "The extension frame header length is outside the protocol limit.",
        ));
    }
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).await?;
    let header: Header = serde_json::from_slice(&bytes)
        .map_err(|_| invalid("The extension frame header is invalid."))?;
    if header.kind.is_empty() || header.payload_length > PAYLOAD_LIMIT {
        return Err(invalid(
            "The extension frame type or payload length is invalid.",
        ));
    }
    let mut payload = vec![0; header.payload_length];
    reader.read_exact(&mut payload).await?;
    Ok(Some(Frame { header, payload }))
}

pub(super) async fn write(writer: &mut (impl AsyncWrite + Unpin), frame: &Frame) -> io::Result<()> {
    if frame.payload.len() > PAYLOAD_LIMIT || frame.header.payload_length != frame.payload.len() {
        return Err(invalid("The extension frame exceeds the payload limit."));
    }
    let header = serde_json::to_vec(&frame.header)
        .map_err(|_| invalid("Could not encode the extension frame."))?;
    if header.len() > HEADER_LIMIT {
        return Err(invalid("The extension frame exceeds the header limit."));
    }
    writer
        .write_all(&(header.len() as u32).to_le_bytes())
        .await?;
    writer.write_all(&header).await?;
    writer.write_all(&frame.payload).await?;
    writer.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn reads_distinct_frames_with_binary_payloads() {
        let first = Frame::new(
            "result",
            Some(3),
            json!({"eof":false}),
            vec![0, 127, 255, 10],
        );
        let second = Frame::new("result", Some(4), json!({"eof":true}), vec![]);
        let mut stream = Vec::new();
        write(&mut stream, &first).await.unwrap();
        write(&mut stream, &second).await.unwrap();
        let mut stream = stream.as_slice();
        let first = read(&mut stream).await.unwrap().unwrap();
        assert_eq!(first.header.id, Some(3));
        assert_eq!(first.payload, [0, 127, 255, 10]);
        let second = read(&mut stream).await.unwrap().unwrap();
        assert_eq!(second.header.id, Some(4));
        assert_eq!(second.header.data["eof"], true);
        assert!(read(&mut stream).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn rejects_bad_lengths_before_allocating_the_payload() {
        for bytes in [vec![1, 0, 1, 0], b"\x02\x00\x00\x00[]".to_vec(), {
            let json = br#"{"type":"result","payloadLength":262145}"#;
            let mut bytes = (json.len() as u32).to_le_bytes().to_vec();
            bytes.extend(json);
            bytes
        }] {
            assert_eq!(
                read(&mut bytes.as_slice()).await.unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
        assert_eq!(
            read(&mut &[3, 0][..]).await.unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }
}
