/**
 * @file dashboard/js/pages/index/chart-theme.js
 * @description Chart.js theme plugin for the Overview (tooltip colors, axis colors, waveform readouts).
 * Loaded synchronously in <head> after chart.umd.min.js.
 */
      /* Enterprise Light: Chart.js theme plugin (additive; no existing function is modified).
         Shake-level colours come from safe-levels.js (Minor slate · Moderate amber · Strong orange · Severe red). */
      (function(){
        if(!window.Chart) return;
        var AXL = ['#0284C7','#BE185D','#6D28D9'];   // X sky · Y rose · Z violet (CVD-calibrated)
        window.Chart.register({
          id:'safeLightTheme',
          beforeInit:function(c){
            var o = c.config.options || {}, d = c.config.data || {}, t = c.config.type;
            o.plugins = o.plugins || {};
            var tt = o.plugins.tooltip = o.plugins.tooltip || {};
            tt.backgroundColor='#0F172A'; tt.borderColor='#0F172A'; tt.titleColor='#CBD5E1'; tt.bodyColor='#FFFFFF';
            tt.cornerRadius=8; tt.padding=8;
            if(t==='line'){
              (d.datasets||[]).forEach(function(ds,i){
                var col = AXL[i] || ds.borderColor;
                ds.borderColor=col; ds.pointBackgroundColor=col; ds.pointBorderColor='#FFFFFF';
                ds.fill=false; ds.borderWidth=1.5; ds.tension=.25;
              });
              var y = o.scales && o.scales.y;
              if(y){
                y.grid = y.grid || {}; y.grid.color='#E2E8F0';
                y.ticks = y.ticks || {}; y.ticks.color='#64748B';
                y.ticks.font = { family:"'JetBrains Mono', ui-monospace, monospace", size:11 };
              }
            } else if(t==='doughnut'){
              (d.datasets||[]).forEach(function(ds){ ds.borderColor='#FFFFFF'; ds.borderWidth=2; ds.hoverOffset=4; });
            }
          },
          afterUpdate:function(c){
            if(!c.canvas || c.canvas.id!=='history-chart') return;
            var ids=['wf-rx','wf-ry','wf-rz'], lab=['X','Y','Z'];
            (c.data.datasets||[]).forEach(function(ds,i){
              var el=document.getElementById(ids[i]); if(!el) return;
              var v=+ds.data[ds.data.length-1];
              el.textContent = lab[i]+' '+(Number.isFinite(v) ? (v>=0?'+':'')+v.toFixed(2) : '—');
            });
          }
        });
      })();
