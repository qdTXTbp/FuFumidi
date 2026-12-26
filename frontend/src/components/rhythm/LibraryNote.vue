<script setup>
defineProps({index:{type:Number,required:true}});
</script>
<template>
  <svg class="lv-note-art" viewBox="0 0 120 120" aria-hidden="true">
  <g fill="none" stroke="currentColor" stroke-width="3.4" opacity=".23">
    <circle cx="60" cy="60" r="51"/>
    <circle cx="60" cy="60" r="42" stroke-width="10" stroke-dasharray="97 11 27 10"/>
    <circle cx="60" cy="60" r="33" stroke-width="2" stroke-dasharray="87 12 37 8"/>
  </g>
  <g class="lv-note-path" fill="currentColor" stroke="var(--note-outline,var(--lib-cream))" stroke-width="2.4" stroke-linejoin="round">
    <path v-if="index===0" d="M72 22Q63 46 67 74C69 95 29 97 42 72Q47 64 57 65Q58 37 72 22Z"/>
    <path v-else-if="index===1" d="M39 66Q39 46 52 29L93 23Q86 43 92 69C94 86 64 95 65 77Q66 66 81 65L79 39L56 44Q49 60 52 77C51 100 16 100 22 81Q24 70 39 66Z"/>
    <path v-else-if="index===2" fill-rule="evenodd" d="M24 73Q23 47 34 31L103 21Q99 38 106 68C107 86 81 89 81 76Q81 66 94 63L91 45L72 48Q69 60 72 75C72 93 46 97 47 83Q48 72 61 70L60 50L39 53Q34 66 36 81C36 97 10 104 9 90Q9 77 24 73ZM38 42L92 33V30L39 37Z"/>
    <g v-else>
      <path d="M6 43L30 28L30 16L43 20L51 7L60 18L75 9L82 20L96 15L94 28L114 43L88 37L81 44L72 35L49 35L41 43L32 35ZM39 54L71 50L83 54L73 66L56 63L69 84C82 108 45 118 44 97Q43 85 55 81ZM9 57L36 52L32 64L22 64L33 78C46 91 22 99 20 86Q20 79 25 77ZM86 74L96 49L109 56L94 84C89 98 72 91 76 81Q79 74 86 74Z"/>
      <path d="M55 27L60 14L65 27L79 30L65 34L60 47L55 34L42 30Z" fill="var(--lib-lemon)"/>
    </g>
  </g>
</svg>
</template>
<style scoped>
.lv-note-art{aspect-ratio:1;}
.lv-note-path{color:var(--note-ink,currentColor);}
</style>
