<script setup>
import HighlightMark from './HighlightMark.vue';

defineProps({
  title: { type: String, required: true },
  error: String,
  saved: Boolean,
});
</script>

<template>
  <div class="setting">
    <div class="question">
      <h3>{{ title }}</h3>
      <span class="state" role="status">
        <Transition name="pop"><HighlightMark v-if="saved" active appear tag="span">已保存</HighlightMark></Transition>
      </span>
    </div>
    <div class="answer">
      <slot />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
  </div>
</template>

<style scoped>
.setting {
  display: grid;
  gap: var(--s3);
}
.question {
  display: flex;
  align-items: center;
  gap: var(--s3);
  min-height: 24px;
}
h3 {
  font-size: var(--fs-lead);
}
.state {
  font-size: var(--fs-aux);
  font-weight: 700;
}
.answer {
  display: grid;
  justify-items: start;
  gap: var(--s3);
}
.error {
  color: var(--danger);
  font-weight: 600;
}
</style>
