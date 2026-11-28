package demo;

import java.util.Date;
import org.joda.time.DateTime;

public class TimeSample {
    public Date now() {
        return new Date();
    }

    public DateTime legacy() {
        return new DateTime();
    }
}
