"""数据更新回归：时间戳兼容、覆盖顺序、无效行情不落盘、分时跨月不丢片。"""
import asyncio
import importlib
import json
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pandas as pd

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
update=importlib.import_module('update_all_data')
daily=importlib.import_module('update_daily_data')
intraday=importlib.import_module('build_intraday_chunks')


def frame(times, closes=None):
    return pd.DataFrame({'time':times,'open':[10.]*len(times),'high':[12.]*len(times),'low':[9.]*len(times),
                         'close':closes or [11.]*len(times),'volume':[1.]*len(times)})


class UpdateTests(unittest.TestCase):
    def test_alias_backfill_does_not_duplicate_legacy_daily_timestamps(self):
        day=86400
        old=frame([day+57600,2*day+57600,8*day,9*day])
        fresh=frame([day,2*day,8*day,9*day,10*day],[10.5]*5)
        merged=update.merge_chart_history(old,fresh,day)
        self.assertEqual(merged.time.tolist(),[day+57600,2*day+57600,8*day,9*day,10*day])
        self.assertEqual(merged.iloc[0]['close'],11.)
        self.assertEqual(merged.iloc[-2]['close'],10.5)

    def test_fresh_values_win_for_same_timestamp(self):
        merged=update.merge_frame(frame([1,2]),frame([2,3],[10.5,11.5]))
        self.assertEqual(merged.time.tolist(),[1,2,3])
        self.assertEqual(merged.iloc[1]['close'],10.5)

    def test_invalid_candle_does_not_replace_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'bars.parquet'
            original=frame([1,2]);update.atomic_frame(original,path)
            invalid=frame([1,2],[20.,11.])
            with self.assertRaises(ValueError):update.atomic_frame(invalid,path)
            pd.testing.assert_frame_equal(pd.read_parquet(path),original)

    def test_intraday_tail_is_persisted_to_each_month_and_preserves_existing_rows(self):
        class Clock(datetime):
            @classmethod
            def now(cls,tz=None):return cls(2026,11,1,1,0,tzinfo=timezone.utc)
        oct_time=int(datetime(2026,10,31,23,30,tzinfo=timezone.utc).timestamp())
        nov_time=int(datetime(2026,11,1,tzinfo=timezone.utc).timestamp())
        async def archive(*_):return None
        async def tail(*_):return [(oct_time+900,10.,12.,9.,11.,1.),(nov_time,10.,12.,9.,11.,1.)]
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);out=root/'BTC'/'15m';out.mkdir(parents=True)
            intraday.write_bin(out/'2026-10.bin',[(oct_time,10.,12.,9.,11.,1.)])
            with patch.object(intraday,'OUT_ROOT',root),patch.object(intraday,'REPO',root),patch.object(intraday,'LISTING_MONTH',{'BTC':'2026-10'}),patch.object(intraday,'datetime',Clock),patch.object(intraday,'fetch_archive',archive),patch.object(intraday,'fetch_api_range',tail):
                asyncio.run(intraday.build_one(None,'BTC','15m',False,False))
            manifest=json.loads((out/'manifest.json').read_text())
            self.assertEqual([c['n'] for c in manifest['chunks']],[2,1])
            self.assertEqual(manifest['total'],3)
            self.assertEqual(int(struct.unpack('<6d',(out/'2026-11.bin').read_bytes())[0]),nov_time)
            self.assertTrue((out/'2026-11.js').exists())

    def test_merge_alias_frame_handles_mixed_datetime_units_and_cutoff(self):
        day=86400
        t0=int(datetime(2026,11,30,tzinfo=timezone.utc).timestamp())
        t1=t0+day
        t2=t1+day
        rows=[
            [t1*1000,'10','12','9','11','5',(t2*1000)-1,'55',42,'2','22'],
            [t2*1000,'11','13','10','12','6',((t2+day)*1000)-1,'72',50,'3','36'],
        ]
        for mode in ('ns','ms','us','s','object'):
            ot=pd.to_datetime([t0*1000],unit='ms',utc=True)
            ct=pd.to_datetime([(t1*1000)-1],unit='ms',utc=True)
            if mode=='object':
                ot_col=pd.Series([pd.Timestamp(t0,unit='s',tz='UTC')],dtype='object')
                ct_col=pd.Series([pd.Timestamp((t1*1000)-1,unit='ms',tz='UTC')],dtype='object')
            else:
                ot_col=ot.as_unit(mode)
                ct_col=ct.as_unit(mode)
            alias_old=pd.DataFrame({
                'open_time':ot_col,'open':[9.],'high':[10.],'low':[8.],'close':[9.5],'volume':[4.],
                'close_time':ct_col,'quote_volume':[38.],'trades':pd.Series([30],dtype='Int64'),
                'taker_buy_base':[2.],'taker_buy_quote':[19.],
            })
            # cutoff 仅允许 t0 与 t1 收盘，t2 尚未收盘应被过滤
            merged=update.merge_alias_frame(alias_old,rows,day,cutoff=t2)
            self.assertEqual(str(merged['open_time'].dtype),'datetime64[ns, UTC]',msg=mode)
            self.assertEqual(str(merged['close_time'].dtype),'datetime64[ns, UTC]',msg=mode)
            self.assertEqual(len(merged),2,msg=mode)
            self.assertEqual(int(merged['open_time'].iloc[-1].timestamp()),t1,msg=mode)

    def test_yahoo_frame_outputs_epoch_seconds_for_all_datetime_units(self):
        expected=[
            int(datetime(1962,1,2,tzinfo=timezone.utc).timestamp()),
            int(datetime(2026,12,15,tzinfo=timezone.utc).timestamp()),
        ]
        base_idx=pd.to_datetime(['1962-01-02','2026-12-15'],utc=True)
        for unit in ('s','ms','us','ns'):
            raw=pd.DataFrame({
                'Open':[10.,20.],'High':[12.,22.],'Low':[9.,19.],'Close':[11.,21.],'Volume':[100.,200.],
            },index=base_idx.as_unit(unit))
            out=daily._yahoo_frame(raw)
            self.assertEqual(out['time'].dtype,'int64',msg=unit)
            self.assertEqual(out['time'].tolist(),expected,msg=unit)
        # 亚秒时间戳向下取整到秒而非报错
        sub_raw=pd.DataFrame({
            'Open':[10.],'High':[12.],'Low':[9.],'Close':[11.],'Volume':[100.],
        },index=pd.to_datetime(['2026-12-15 00:00:00.500'],utc=True))
        self.assertEqual(daily._yahoo_frame(sub_raw)['time'].tolist(),[expected[1]])

    def test_update_stock_rejects_corrupt_old_timestamp(self):
        day=86400
        t0=int(datetime(2026,11,30,tzinfo=timezone.utc).timestamp())
        with tempfile.TemporaryDirectory() as directory:
            data_root=Path(directory)
            path=data_root/'stocks'/'AAPL_1day.parquet'
            path.parent.mkdir(parents=True)
            original=frame([t0-day,t0])
            original.to_parquet(path,index=False)
            corrupt=frame([1,t0+day])
            with patch.object(daily,'DATA_ROOT',data_root),patch.object(daily,'_fetch_yahoo_increment',return_value=corrupt):
                with self.assertRaises(ValueError):
                    daily.update_stock('AAPL_1day','AAPL')
            pd.testing.assert_frame_equal(pd.read_parquet(path),original)

    def test_parquet_cache_restores_only_newer_valid_files_and_scopes_1d(self):
        day=86400
        t0=int(datetime(2026,11,29,tzinfo=timezone.utc).timestamp())
        t1,t2=t0+day,t0+2*day
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            cache=root/'_cached_data'
            for rel,df in [
                ('crypto/BTC_USD_1day.parquet',frame([t0,t1])),
                ('crypto/ETH_USD_1day.parquet',frame([t0,t1,t2])),
                ('stocks/AAPL_1day.parquet',frame([t0,t1])),
                ('crypto/BTC_USD_1h.parquet',frame([t0,t0+3600])),
                ('crypto/BTCUSDT_1d.parquet',pd.DataFrame({'open_time':pd.to_datetime([t0],unit='s',utc=True).as_unit('ns'),'close':[10.]})),
            ]:
                p=root/'data'/rel
                p.parent.mkdir(parents=True,exist_ok=True)
                df.to_parquet(p,index=False)
            for rel,df in [
                ('crypto/BTC_USD_1day.parquet',frame([t0,t1,t2])),              # 更新 -> 恢复
                ('crypto/ETH_USD_1day.parquet',frame([t0,t1])),                 # 更旧 -> 跳过
                ('stocks/AAPL_1day.parquet',frame([1,t0,t1,t2])),               # 起点前移异常 -> 跳过
                ('crypto/BTCUSDT_1d.parquet',pd.DataFrame({'open_time':pd.to_datetime([t0,t1],unit='s',utc=True).as_unit('ms'),'close':[10.,11.]})),  # ms 主档更新 -> 恢复并转 ns
                ('crypto/UNKNOWN_1day.parquet',frame([t0,t1,t2])),              # 目标不存在 -> 跳过
            ]:
                p=cache/rel
                p.parent.mkdir(parents=True,exist_ok=True)
                df.to_parquet(p,index=False)
            with patch.object(update,'REPO',root):
                self.assertEqual(update.restore_parquet_cache(cache,only_1d=True),2)
                self.assertEqual(pd.read_parquet(root/'data'/'crypto'/'BTC_USD_1day.parquet')['time'].tolist(),[t0,t1,t2])
                self.assertEqual(pd.read_parquet(root/'data'/'crypto'/'ETH_USD_1day.parquet')['time'].tolist(),[t0,t1,t2])
                self.assertEqual(pd.read_parquet(root/'data'/'stocks'/'AAPL_1day.parquet')['time'].tolist(),[t0,t1])
                alias=pd.read_parquet(root/'data'/'crypto'/'BTCUSDT_1d.parquet')
                self.assertEqual(str(alias['open_time'].dtype),'datetime64[ns, UTC]')
                self.assertEqual(len(alias),2)
                self.assertFalse((root/'data'/'crypto'/'UNKNOWN_1day.parquet').exists())
                # 保存时仅保留 1day / crypto/*1d，不包含 1h 且清理旧 UNKNOWN 文件
                self.assertEqual(update.save_parquet_cache(cache,only_1d=True),4)
                self.assertFalse((cache/'crypto'/'BTC_USD_1h.parquet').exists())
                self.assertFalse((cache/'crypto'/'UNKNOWN_1day.parquet').exists())


if __name__=='__main__':unittest.main()
