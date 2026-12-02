import("./readme/runner.mjs")
  .then(({ runReadmeScreenshots }) => runReadmeScreenshots())
  .catch((err) => {
    console.error("生成 README 截图失败:", err);
    process.exit(1);
  });
