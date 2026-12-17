//! Text recognition. Two engines give the same output: text fragments with boxes.
//! Grouping into lines and bubbles happens in the UI code, shared by both.
pub mod builtin;
pub mod screenai;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Fragment {
    pub text: String,
    /// Centre of the fragment.
    pub cx: f32,
    pub cy: f32,
    /// Size along and across the text.
    pub w: f32,
    pub h: f32,
    /// Tilt in radians, clockwise.
    pub angle: f32,
    pub conf: f32,
}

/// RGBA8, row by row, no padding.
pub struct Image<'a> {
    pub w: usize,
    pub h: usize,
    pub data: &'a [u8],
}

impl<'a> Image<'a> {
    pub fn new(w: usize, h: usize, data: &'a [u8]) -> Result<Self, String> {
        if w == 0 || h == 0 || w > 20000 || h > 20000 || data.len() != w * h * 4 {
            return Err(format!("Bad fragment size: {w}×{h}, {} bytes", data.len()));
        }
        Ok(Image { w, h, data })
    }
}
