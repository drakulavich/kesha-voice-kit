use anyhow::Result;

/// Advertised by every build that answers `models --json`; the CLI asks it only then.
pub const MODELS_FEATURE: &str = "models";

/// `models --json`: whether each model component is installed, as the Engine itself
/// would decide before loading it (#1677), and the FluidAudio directories it checks.
pub fn run() -> Result<()> {
    let roots = crate::models::ModelRoots::resolve()?;
    let doc = serde_json::json!({
        "components": crate::models::component_states(&roots),
        "roots": roots.fluid_dirs(),
    });
    println!("{doc}");
    Ok(())
}
