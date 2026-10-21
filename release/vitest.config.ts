import { defineConfig } from 'vitest/config'
// Files share one explicitly local PostgreSQL fixture; concurrency is tested within controlled cases.
export default defineConfig({ test: { fileParallelism: false } })
