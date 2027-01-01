<script setup>
import {ref} from 'vue';
import {t} from '../../core/i18n.js';
import {useAppStore} from '../../stores/app';
const busy=ref(false);
const emit=defineEmits(['installed']);
const app=useAppStore();
async function select(){
  if(busy.value)return;
  busy.value=true;
  try{
    const bridge=window.fuBridge;
    const file=await bridge.pickFile({filters:[{name:'Dettato.cpp',extensions:['zip']}]});
    if(!file)return;
    const res=await bridge.modelImportLocal(file,'dettato_native');
    if(!res?.ok)throw Error(res?.error||t('导入失败'));
    emit('installed');
    app.toast(t('原生引擎已校验并安装'),'ok');
  }catch(error){app.toast(error.message||t('导入失败'),'warn');}
  finally{busy.value=false;}
}
</script>
<template>
  <button type="button" class="btn sm" data-native-import :disabled="busy" @click="select">
    {{busy?t('正在校验'):t('导入原生引擎包')}}
  </button>
</template>
