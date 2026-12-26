<script setup>
import {ref,watch} from 'vue';
import LibrarySleeve from './LibrarySleeve.vue';
import {libraryCover} from '../../core/rhythm/library.js';
import {sleeveScene} from '../../core/rhythm/library-art.js';
const props=defineProps({item:{type:Object,required:true},wide:Boolean,small:Boolean});
const failed=ref(false);
watch(()=>props.item.cover,()=>{failed.value=false;});
</script>
<template>
  <img v-if="libraryCover(item.cover)&&!failed" alt="" class="lv-photo" :src="item.cover" @error="failed=true" decoding="async" loading="lazy">
  <LibrarySleeve v-else :wide="wide" :small="small" :scene="sleeveScene(item)" :identity="item.artId||item.id||item.key"/>
</template>
<style scoped>
.lv-photo{display:block;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;}
</style>
