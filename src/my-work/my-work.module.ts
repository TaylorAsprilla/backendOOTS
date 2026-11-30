import { Module } from '@nestjs/common';
import { CasesModule } from '../cases/cases.module';
import { MyWorkController } from './my-work.controller';
import { MyWorkService } from './my-work.service';
import { RemindersService } from './reminders.service';

@Module({
  imports: [CasesModule],
  controllers: [MyWorkController],
  providers: [MyWorkService, RemindersService],
})
export class MyWorkModule {}
