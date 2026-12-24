//! The error list in Settings.

use serde::Deserialize;
use serde_json::Value;

use crate::errors;
use super::{JsonRpcError, parse_params, to_value, internal_error, unknown_method};

pub(super) async fn dispatch(method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
        "errors.list" => to_value(errors::report()),
        "errors.report" => {
            #[derive(Deserialize)]
            struct ReportParams {
                message: String,
                detail: String,
            }
            let params: ReportParams = parse_params(params)?;
            errors::record(errors::Source::Interface, &params.message, &params.detail);
            Ok(Value::Null)
        }
        "errors.clear" => to_value(errors::clear().map_err(internal_error)?),
        _ => Err(unknown_method(method)),
    }
}
