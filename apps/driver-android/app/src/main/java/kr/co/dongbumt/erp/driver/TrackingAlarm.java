package kr.co.dongbumt.erp.driver;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Wake an existing shift when the screen-off process was asleep. */
public final class TrackingAlarm extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) { TrackingService.onAlarm(); }
}
