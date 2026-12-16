import { MergeJobManager } from '../../../src/plugin/job-manager.js'

// 在全新的进程里只给出任务目录和编号，恢复过程不能依赖之前的引擎实例。
const [, , workspace, jobId] = process.argv
const jobs = new MergeJobManager(workspace, {
  async compare() { throw new Error('读取已保存的任务时不应重新比较') },
  async exportMerged() { throw new Error('读取任务时不应导出') },
})
process.stdout.write(JSON.stringify(await jobs.getJob(jobId)))
