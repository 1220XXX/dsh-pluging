import { DocumentEngine } from '../../../src/engine/document-engine.js'
import { MergeJobManager } from '../../../src/plugin/job-manager.js'

const [, , directory, jobId] = process.argv
const engine = new DocumentEngine()
const jobs = new MergeJobManager(directory, {
  async compare() { throw new Error('恢复任务不应重新比较') },
  exportMerged: input => engine.exportMerged(input),
})
process.stdout.write(JSON.stringify(await jobs.exportJob(jobId)))
