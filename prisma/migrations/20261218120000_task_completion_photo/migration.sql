-- The founder's fixes of 2026-12-18: a task's completion photo, as in TAY.
--
-- The assignee or a manager attaches a photo of the finished work. It is
-- kept in the media bucket; the row holds its `gs://` URI and when it was
-- attached. A later photo replaces it. Both columns are set together or
-- not at all.
ALTER TABLE "Task" ADD COLUMN "completionPhotoUrl" TEXT;
ALTER TABLE "Task" ADD COLUMN "completionPhotoAt" TIMESTAMP(3);

ALTER TABLE "Task"
  ADD CONSTRAINT "Task_completionPhoto_check"
  CHECK (("completionPhotoUrl" IS NULL) = ("completionPhotoAt" IS NULL));
