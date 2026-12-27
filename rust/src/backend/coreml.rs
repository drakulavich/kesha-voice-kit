//! The Core ML calls of the GigaAM encoder: open a compiled model, predict from named arrays, read an output by its strides.

use std::cell::RefCell;
use std::ffi::c_void;
use std::panic::AssertUnwindSafe;
use std::path::Path;
use std::ptr::NonNull;

use anyhow::{anyhow, bail, Context, Result};
use block2::StackBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::AnyThread;
use objc2_core_ml::{
    MLComputeUnits, MLDictionaryFeatureProvider, MLFeatureProvider, MLFeatureValue, MLModel,
    MLModelConfiguration, MLMultiArray, MLMultiArrayDataType,
};
use objc2_foundation::{NSArray, NSDictionary, NSInteger, NSNumber, NSString, NSURL};

use super::onnx::load_failed;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Units {
    Cpu,
    CpuAndGpu,
}

/// One function of a compiled `.mlmodelc`.
pub struct Model {
    model: Retained<MLModel>,
    name: String,
}

/// A Core ML array: an input made from f32 values, or an output to read or to pass to the next model.
pub struct Array(Retained<MLMultiArray>);

impl Model {
    pub fn open(path: &Path, function: &str, units: Units) -> Result<Self> {
        let model = catch(|| {
            let url = NSURL::from_directory_path(path).ok_or_else(|| anyhow!("not a file path"))?;
            // SAFETY: a plain allocation of an empty configuration.
            let config = unsafe { MLModelConfiguration::new() };
            // SAFETY: the setter copies the string.
            unsafe { config.setFunctionName(Some(&NSString::from_str(function))) };
            let units = match units {
                Units::Cpu => MLComputeUnits::CPUOnly,
                Units::CpuAndGpu => MLComputeUnits::CPUAndGPU,
            };
            // SAFETY: both values are members of MLComputeUnits.
            unsafe { config.setComputeUnits(units) };
            // SAFETY: borrows the URL and the configuration; failure comes back as an NSError.
            unsafe { MLModel::modelWithContentsOfURL_configuration_error(&url, &config) }
                .map_err(|error| anyhow!("{error}"))
        })
        .and_then(|loaded| loaded)
        .map_err(|cause| load_failed(path, format!("function {function}: {cause:#}")))?;
        let name = format!("{} function {function}", path.display());
        Ok(Self { model, name })
    }

    pub fn input_names(&self) -> Vec<String> {
        // SAFETY: a getter on a loaded model.
        let description = unsafe { self.model.modelDescription() };
        // SAFETY: a getter on the model's description.
        let inputs = unsafe { description.inputDescriptionsByName() };
        inputs
            .allKeys()
            .iter()
            .map(|name| name.to_string())
            .collect()
    }

    /// Every output of the prediction, by name.
    pub fn predict(&self, inputs: &[(&str, &Array)]) -> Result<Vec<(String, Array)>> {
        autoreleasepool(|_| self.predict_in_pool(inputs))
            .with_context(|| format!("Core ML prediction of {}", self.name))
    }

    fn predict_in_pool(&self, inputs: &[(&str, &Array)]) -> Result<Vec<(String, Array)>> {
        let keys: Vec<Retained<NSString>> = inputs
            .iter()
            .map(|(name, _)| NSString::from_str(name))
            .collect();
        let values: Vec<Retained<MLFeatureValue>> = inputs
            .iter()
            // SAFETY: borrows the array; the feature value retains it.
            .map(|(_, array)| unsafe { MLFeatureValue::featureValueWithMultiArray(&array.0) })
            .collect();
        let keys: Vec<&NSString> = keys.iter().map(|key| &**key).collect();
        let values: Vec<&AnyObject> = values.iter().map(|value| -> &AnyObject { value }).collect();
        let dictionary = NSDictionary::from_slices(&keys, &values);
        let provider = catch(|| {
            // SAFETY: every value of the dictionary is an MLFeatureValue.
            unsafe {
                MLDictionaryFeatureProvider::initWithDictionary_error(
                    MLDictionaryFeatureProvider::alloc(),
                    &dictionary,
                )
            }
        })?
        .map_err(|error| anyhow!("inputs: {error}"))?;
        let provider: &ProtocolObject<dyn MLFeatureProvider> = ProtocolObject::from_ref(&*provider);
        // SAFETY: borrows the provider; failure comes back as an NSError.
        let result = catch(|| unsafe { self.model.predictionFromFeatures_error(provider) })?
            .map_err(|error| anyhow!("{error}"))?;
        // SAFETY: a getter on the result provider.
        let names = unsafe { result.featureNames() };
        names
            .to_vec()
            .into_iter()
            .map(|name| {
                // SAFETY: `name` is one of the provider's own feature names.
                let value = unsafe { result.featureValueForName(&name) }
                    .ok_or_else(|| anyhow!("output {name} has no value"))?;
                // SAFETY: a getter on the feature value.
                let array = unsafe { value.multiArrayValue() }
                    .ok_or_else(|| anyhow!("output {name} is not an array"))?;
                Ok((name.to_string(), Array(array)))
            })
            .collect()
    }
}

impl Array {
    /// An fp16 array of `shape` holding `values` in row-major order.
    pub fn from_f32(shape: &[usize], values: &[f32]) -> Result<Self> {
        assert_eq!(values.len(), shape.iter().product::<usize>());
        let dimensions: Vec<Retained<NSNumber>> =
            shape.iter().map(|&n| NSNumber::new_usize(n)).collect();
        let dimensions = NSArray::from_retained_slice(&dimensions);
        let array = catch(|| {
            // SAFETY: a fresh allocation; failure comes back as an NSError.
            unsafe {
                MLMultiArray::initWithShape_dataType_error(
                    MLMultiArray::alloc(),
                    &dimensions,
                    MLMultiArrayDataType::Float16,
                )
            }
        })?
        .map_err(|error| anyhow!("fp16 array of shape {shape:?}: {error}"))?;
        let written = RefCell::new(Ok(()));
        let write = StackBlock::new(
            |bytes: NonNull<c_void>, size: NSInteger, strides: NonNull<NSArray<NSNumber>>| {
                // SAFETY: Core ML passes the array's strides, valid for the block's duration.
                let strides = usizes(unsafe { strides.as_ref() });
                // SAFETY: `bytes` holds `size` bytes of fp16 scalars, ours alone inside the block.
                let raw = unsafe {
                    std::slice::from_raw_parts_mut(bytes.as_ptr().cast::<u16>(), size as usize / 2)
                };
                *written.borrow_mut() = write_row_major(shape, &strides, raw, values);
            },
        );
        // SAFETY: the block only writes inside the buffer it is given.
        catch(|| unsafe { array.getMutableBytesWithHandler(&write) })?;
        written.into_inner()?;
        Ok(Self(array))
    }

    pub fn shape(&self) -> Vec<usize> {
        // SAFETY: a getter on the array.
        let shape = unsafe { self.0.shape() };
        usizes(&shape)
    }

    /// The values in row-major order, read by the strides Core ML reports.
    pub fn to_f32(&self) -> Result<Vec<f32>> {
        let shape = self.shape();
        // SAFETY: a getter on the array.
        let strides = unsafe { self.0.strides() };
        let strides = usizes(&strides);
        // SAFETY: a getter on the array.
        let data_type = unsafe { self.0.dataType() };
        if data_type != MLMultiArrayDataType::Float16 && data_type != MLMultiArrayDataType::Float32
        {
            bail!("array of data type {data_type:?}, not fp16 or fp32");
        }
        let values = RefCell::new(Ok(Vec::new()));
        let read = StackBlock::new(|bytes: NonNull<c_void>, size: NSInteger| {
            let size = size as usize;
            *values.borrow_mut() = if data_type == MLMultiArrayDataType::Float16 {
                // SAFETY: `bytes` holds `size` bytes of fp16 scalars, valid for the block's duration.
                let raw =
                    unsafe { std::slice::from_raw_parts(bytes.as_ptr().cast::<u16>(), size / 2) };
                row_major(&shape, &strides, raw)
                    .map(|bits| bits.into_iter().map(f16_to_f32).collect())
            } else {
                // SAFETY: `bytes` holds `size` bytes of fp32 scalars, valid for the block's duration.
                let raw =
                    unsafe { std::slice::from_raw_parts(bytes.as_ptr().cast::<f32>(), size / 4) };
                row_major(&shape, &strides, raw)
            };
        });
        // SAFETY: the block only reads inside the buffer it is given.
        catch(|| unsafe { self.0.getBytesWithHandler(&read) })?;
        values.into_inner()
    }
}

fn catch<R>(call: impl FnOnce() -> R) -> Result<R> {
    objc2::exception::catch(AssertUnwindSafe(call)).map_err(|exception| match exception {
        Some(exception) => anyhow!("Objective-C {exception:?}"),
        None => anyhow!("Objective-C exception without an object"),
    })
}

fn usizes(numbers: &NSArray<NSNumber>) -> Vec<usize> {
    numbers.iter().map(|number| number.as_usize()).collect()
}

/// The offset of each element of `shape` in a buffer of `len` scalars, in row-major order.
fn offsets(shape: &[usize], strides: &[usize], len: usize) -> Result<Vec<usize>> {
    let offsets: Vec<usize> =
        shape
            .iter()
            .zip(strides)
            .fold(vec![0], |bases, (&count, &stride)| {
                bases
                    .iter()
                    .flat_map(|&base| (0..count).map(move |i| base + i * stride))
                    .collect()
            });
    if let Some(&outside) = offsets.iter().find(|&&offset| offset >= len) {
        bail!("strides {strides:?} of shape {shape:?} reach offset {outside} of a buffer of {len}");
    }
    Ok(offsets)
}

fn write_row_major(
    shape: &[usize],
    strides: &[usize],
    raw: &mut [u16],
    values: &[f32],
) -> Result<()> {
    for (offset, &value) in offsets(shape, strides, raw.len())?.into_iter().zip(values) {
        raw[offset] = f32_to_f16(value);
    }
    Ok(())
}

fn row_major<T: Copy>(shape: &[usize], strides: &[usize], raw: &[T]) -> Result<Vec<T>> {
    let offsets = offsets(shape, strides, raw.len())?;
    Ok(offsets.into_iter().map(|offset| raw[offset]).collect())
}

/// Rounds to nearest, ties to even.
fn f32_to_f16(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 0xff) as i32;
    let mantissa = bits & 0x7f_ffff;
    if exponent == 0xff {
        return sign | 0x7c00 | if mantissa == 0 { 0 } else { 0x200 };
    }
    let exponent = exponent - 127 + 15;
    if exponent >= 0x1f {
        return sign | 0x7c00;
    }
    let (kept, shift) = if exponent > 0 {
        (((exponent as u32) << 23) | mantissa, 13)
    } else if exponent >= -10 {
        (mantissa | 0x80_0000, (14 - exponent) as u32)
    } else {
        return sign;
    };
    let half = kept >> shift;
    let rest = kept & ((1 << shift) - 1);
    let tie = 1 << (shift - 1);
    let rounded = half + u32::from(rest > tie || (rest == tie && half & 1 == 1));
    sign | rounded as u16
}

fn f16_to_f32(bits: u16) -> f32 {
    let sign = if bits & 0x8000 == 0 { 1.0 } else { -1.0 };
    let exponent = u32::from((bits >> 10) & 0x1f);
    let mantissa = u32::from(bits & 0x3ff);
    match exponent {
        0 => sign * mantissa as f32 / (1 << 24) as f32,
        0x1f => f32::from_bits((u32::from(bits & 0x8000) << 16) | 0x7f80_0000 | (mantissa << 13)),
        _ => f32::from_bits(
            (u32::from(bits & 0x8000) << 16) | ((exponent + 112) << 23) | (mantissa << 13),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::{CodedError, ErrorCode};

    #[test]
    fn an_output_with_padded_rows_reads_without_the_padding() {
        let raw = [1.0, 2.0, 3.0, -7.0, 4.0, 5.0, 6.0, -7.0];
        assert_eq!(
            row_major(&[1, 2, 3], &[8, 4, 1], &raw).unwrap(),
            [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
        );
    }

    #[test]
    fn an_output_stored_channel_first_reads_in_row_major_order() {
        let raw = [1.0, 4.0, 2.0, 5.0, 3.0, 6.0];
        assert_eq!(
            row_major(&[1, 2, 3], &[6, 1, 2], &raw).unwrap(),
            [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
        );
    }

    #[test]
    fn contiguous_strides_give_the_values_unchanged() {
        let raw = [0.5, -1.0, 2.0, -3.5, 4.0, 8.25];
        assert_eq!(row_major(&[2, 3], &[3, 1], &raw).unwrap(), raw);
    }

    #[test]
    fn strides_that_point_past_the_values_are_an_error() {
        let raw = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0];
        let error = row_major(&[1, 2, 3], &[8, 4, 1], &raw).err().unwrap();
        assert_eq!(
            error.to_string(),
            "strides [8, 4, 1] of shape [1, 2, 3] reach offset 6 of a buffer of 6"
        );
    }

    #[test]
    fn an_input_whose_strides_leave_the_buffer_is_an_error() {
        let mut raw = [0u16; 6];
        let error = write_row_major(&[1, 2, 3], &[8, 4, 1], &mut raw, &[1.0; 6])
            .err()
            .unwrap();
        assert_eq!(
            error.to_string(),
            "strides [8, 4, 1] of shape [1, 2, 3] reach offset 6 of a buffer of 6"
        );
        assert_eq!(raw, [0; 6]);
    }

    #[test]
    fn fp16_holds_the_values_an_input_carries() {
        assert_eq!(f32_to_f16(0.0), 0x0000);
        assert_eq!(f32_to_f16(1.0), 0x3c00);
        assert_eq!(f32_to_f16(-11.5), 0xc9c0);
        assert_eq!(f16_to_f32(0xc9c0), -11.5);
        for value in [0.0, 1.0, -11.5, -9.87, 1e-6] {
            let back = f16_to_f32(f32_to_f16(value));
            assert!(
                (back - value).abs() <= value.abs() / 2048.0 + 6e-8,
                "{value} came back as {back}"
            );
        }
    }

    #[test]
    fn an_fp16_array_gives_back_its_shape_and_values() {
        let array = Array::from_f32(&[1, 2, 3], &[0.0, 1.0, -11.5, 2.5, -0.25, 64.0]).unwrap();
        assert_eq!(array.shape(), [1, 2, 3]);
        assert_eq!(array.to_f32().unwrap(), [0.0, 1.0, -11.5, 2.5, -0.25, 64.0]);
    }

    #[test]
    fn opening_a_path_without_a_model_names_the_path_and_the_function() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stage-00.mlmodelc");
        let error = Model::open(&path, "main", Units::Cpu).err().unwrap();
        let message = format!("{error:#}");
        assert!(message.contains(&path.display().to_string()), "{message}");
        assert!(message.contains("function main"), "{message}");
        assert_eq!(
            error.downcast_ref::<CodedError>().map(|e| e.code),
            Some(ErrorCode::ModelLoad)
        );
    }
}
