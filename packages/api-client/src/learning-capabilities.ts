export function learningOptions(options?: { signal?: AbortSignal }) {
  return {
    ...options,
    headers: {
      "X-TSZ-Learning-Capabilities":
        "choice-v1,mastery-v1,wordlist-spelling-v1,strict-choice-v1,practice-config-v1,handwriting-v1,choice-en-to-zh-v1,unified-spelling-v1"
    }
  };
}
