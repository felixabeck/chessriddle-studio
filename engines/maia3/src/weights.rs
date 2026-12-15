//! Reads the tensors that `convert_weights.py` wrote.

use half::f16;
use std::collections::HashMap;

const MAGIC: &[u8] = b"MAIA3W01";

/// The compiled-in weights by tensor name, with their values widened to `f32`.
pub struct Weights(HashMap<String, (Vec<usize>, Vec<f32>)>);

impl Weights {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut reader = Reader(bytes);
        if reader.take(MAGIC.len())? != MAGIC {
            return Err("not a Maia 3 weights file".into());
        }
        let count = reader.u32()?;
        let mut tensors = HashMap::new();
        for _ in 0..count {
            let length = reader.u8()?;
            let name = String::from_utf8_lossy(reader.take(length)?).into_owned();
            let dimensions = reader.u8()?;
            let shape = (0..dimensions)
                .map(|_| reader.u32())
                .collect::<Result<Vec<_>, _>>()?;
            let values = reader
                .take(shape.iter().product::<usize>() * 2)?
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| f16::from_le_bytes(*pair).to_f32())
                .collect();
            tensors.insert(name, (shape, values));
        }
        if !reader.0.is_empty() {
            return Err("the weights file has trailing bytes".into());
        }
        Ok(Self(tensors))
    }

    /// Moves a tensor out, checking that it has the expected shape.
    pub fn take(&mut self, name: &str, shape: &[usize]) -> Result<Vec<f32>, String> {
        let (found, values) = self
            .0
            .remove(name)
            .ok_or_else(|| format!("tensor {name} is missing"))?;
        if found != shape {
            return Err(format!("tensor {name} is {found:?}, expected {shape:?}"));
        }
        Ok(values)
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Result<&'a [u8], String> {
        if length > self.0.len() {
            return Err("the weights file is cut short".into());
        }
        let (head, rest) = self.0.split_at(length);
        self.0 = rest;
        Ok(head)
    }

    fn u8(&mut self) -> Result<usize, String> {
        Ok(usize::from(self.take(1)?[0]))
    }

    fn u32(&mut self) -> Result<usize, String> {
        let bytes = self.take(4)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(values: &[u8]) -> Vec<u8> {
        let mut bytes = MAGIC.to_vec();
        bytes.extend(1u32.to_le_bytes());
        bytes.extend([1, b't', 1]);
        bytes.extend(2u32.to_le_bytes());
        bytes.extend(values);
        bytes
    }

    #[test]
    fn reads_a_tensor_and_checks_its_shape() {
        // 1.0 and -2.0 as 16-bit floats.
        let bytes = file(&[0x00, 0x3c, 0x00, 0xc0]);
        let mut weights = Weights::parse(&bytes).unwrap();
        assert!(weights.take("missing", &[2]).is_err());
        assert_eq!(weights.take("t", &[2]).unwrap(), [1.0, -2.0]);
        assert!(Weights::parse(&bytes).unwrap().take("t", &[1, 2]).is_err());
    }

    #[test]
    fn refuses_a_damaged_file() {
        assert!(Weights::parse(b"something else").is_err());
        assert!(Weights::parse(&file(&[0x00, 0x3c])).is_err());
        assert!(Weights::parse(&file(&[0; 5])).is_err());
    }
}
