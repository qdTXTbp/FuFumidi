import {reactive} from 'vue';
import {reorderJobs} from './creation-queue.js';

// The only mutable order is the work list. IDs refer to immutable source
// positions (a file in a direct import or a logical page in a sheet book).
export function createScoreQueue() {
  let cursor=0;
  const queue=reactive({
    rows:[],current:null,finished:0,stopping:false,
    reset(rows=[]) {
      cursor=0;
      queue.rows=rows.map(row=>typeof row==='number'?{id:row,status:'pending'}:{...row,status:'pending'});
      queue.current=null;
      queue.finished=0;
      queue.stopping=false;
    },
    append(rows) {
      if(queue.stopping)return;
      for(const row of rows)queue.rows.push({...row,status:'pending'});
    },
    next() {
      if(queue.current||queue.stopping)return null;
      while(cursor<queue.rows.length){
        const row=queue.rows[cursor++];
        if(row.status!=='pending')continue;
        row.status='running';
        queue.current=row;
        return row;
      }
      return null;
    },
    finish(row,status) {
      if(row!==queue.current)return;
      row.status=status;
      queue.current=null;
      queue.finished++;
    },
    skip(row) {
      if(row.status!=='pending'||!queue.rows.includes(row))return;
      row.status='canceled';
      queue.finished++;
    },
    stop() {
      queue.stopping=true;
      for(let i=cursor;i<queue.rows.length;i++){
        const row=queue.rows[i];
        if(row.status==='pending'){
          row.status='canceled';
          queue.finished++;
        }
      }
    },
    retry(row) {
      if(queue.current||!queue.rows.includes(row)||!['error','canceled','skipped'].includes(row.status))return false;
      row.status='pending';
      row.error='';
      row.cancelRequested=false;
      queue.finished--;
      queue.stopping=false;
      cursor=0;
      return true;
    },
    move(from,to,before) {
      if(queue.stopping)return;
      // Recheck eligibility on drop, even when a worker has started since
      // the initial pointer press. Never shuffle a running or finished slot.
      const waiting=queue.rows.filter(row=>row.status==='pending').map(row=>row.id);
      return reorderJobs(queue.rows,waiting,from,to,before);
    },
    get firstWaiting() {
      for(let i=cursor;i<queue.rows.length;i++){
        const row=queue.rows[i];
        if(row.status==='pending')return row;
      }
      return null;
    },
    promote(row) {
      const first=queue.firstWaiting;
      return first&&queue.move(row.id,first.id,true)?queue.rows.indexOf(row):-1;
    },
  });
  return queue;
}
