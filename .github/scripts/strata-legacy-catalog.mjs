export function withoutStrata(catalog) {
  const data = structuredClone(catalog)
  for (const [id, model] of Object.entries(data.models))
    if (
      ['strata', 'strata-cuda', 'strata-profile'].includes(model.kind) ||
      (model.kind === 'auxiliary' && ['dspark', 'lora'].includes(model.definition.method))
    )
      delete data.models[id]
  // The Atomic Engine collection and its Qwen4 file selection were added after this snapshot.
  delete data.collections['atomic-engine-models']
  delete data.models['chat:AtomicChat/Qwen4-35B-A3B-GGUF'].variants['atomic-engine']
  delete data.models['chat:AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF'].variants['atomic-engine']
  delete data.collections['strata-models']
  delete data.collections['strata-cuda-models']
  delete data.collections['strata-profile-models']
  // Splash is optional and was added after the legacy snapshot.
  delete data.collections['splash-models']
  return data
}
